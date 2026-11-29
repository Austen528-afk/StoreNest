-- Server-only PostgREST boundary for Paystack operations. The private ledger
-- schema stays unexposed; Vercel Preview uses these narrow public RPC wrappers.

CREATE OR REPLACE FUNCTION private.guard_card_order_preparation_payment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.payment_method = 'card'
     AND NEW.status IN ('accepted', 'preparing', 'prepared', 'ready', 'completed')
     AND (
       TG_OP = 'INSERT'
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
     ) THEN
    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'A card order cannot proceed until Paystack funds are verified as reserved.'
        USING errcode = '23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM private.card_payment_attempts AS attempt
      WHERE attempt.order_id = NEW.id
        AND attempt.payment_state IN (
          'funds_reserved', 'exchange_confirmed', 'capture_requested',
          'capture_ongoing', 'payment_captured'
        )
    ) THEN
      RAISE EXCEPTION 'A card order cannot proceed until Paystack funds are verified as reserved.'
        USING errcode = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.guard_card_order_preparation_payment() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS storefront_card_requires_reserved_funds ON public.storefront_orders;
CREATE TRIGGER storefront_card_requires_reserved_funds
  BEFORE INSERT OR UPDATE ON public.storefront_orders
  FOR EACH ROW EXECUTE FUNCTION private.guard_card_order_preparation_payment();

ALTER TABLE private.card_payment_attempt_events
  DROP CONSTRAINT IF EXISTS card_payment_attempt_events_event_type_check;
ALTER TABLE private.card_payment_attempt_events
  ADD CONSTRAINT card_payment_attempt_events_event_type_check CHECK (event_type IN (
    'payment_authorized', 'funds_reserved', 'exchange_confirmed',
    'capture_requested', 'capture_ongoing', 'payment_captured', 'capture_failed',
    'payment_failed', 'settlement_pending', 'settlement_failed', 'settlement_confirmed',
    'authorization_released', 'authorization_release_failed', 'abandoned', 'expired', 'cancelled',
    'refund_pending', 'refunded', 'disputed', 'chargeback', 'capture_uncertain'
  ));

CREATE OR REPLACE FUNCTION private.record_card_authorization_release_failure(
  p_payment_attempt_id uuid,
  p_provider_event_id text,
  p_provider_reference text,
  p_amount_cents bigint,
  p_currency text,
  p_evidence_sha256 text
)
RETURNS TABLE (payment_attempt_id uuid, payment_state text, duplicate boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_attempt private.card_payment_attempts%ROWTYPE;
  v_event private.card_payment_attempt_events%ROWTYPE;
  v_event_key text;
  v_facts jsonb;
BEGIN
  SELECT * INTO v_attempt FROM private.card_payment_attempts
   WHERE id = p_payment_attempt_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Card payment attempt not found.' USING errcode = 'P0002'; END IF;
  IF p_provider_event_id IS NULL OR pg_catalog.btrim(p_provider_event_id) = ''
     OR p_provider_reference IS DISTINCT FROM v_attempt.provider_reference
     OR p_amount_cents IS DISTINCT FROM v_attempt.payment_amount_cents
     OR p_currency IS DISTINCT FROM v_attempt.currency
     OR p_evidence_sha256 IS NULL OR p_evidence_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Provider release-failure evidence does not match the authorization.' USING errcode = '22023';
  END IF;
  v_event_key := 'paystack:' || v_attempt.id::text || ':' || p_provider_event_id || ':release-failed';
  v_facts := pg_catalog.jsonb_build_object(
    'reference', p_provider_reference,
    'amount_cents', p_amount_cents,
    'currency', p_currency,
    'provider_status', 'failed'
  );
  SELECT * INTO v_event FROM private.card_payment_attempt_events
   WHERE idempotency_key = v_event_key;
  IF FOUND THEN
    IF v_event.evidence_sha256 IS DISTINCT FROM p_evidence_sha256 OR v_event.facts IS DISTINCT FROM v_facts THEN
      RAISE EXCEPTION 'Duplicate release-failure event conflicts with recorded evidence.' USING errcode = '23505';
    END IF;
    RETURN QUERY SELECT v_attempt.id, v_attempt.payment_state, true;
    RETURN;
  END IF;
  IF v_attempt.payment_state NOT IN ('funds_reserved', 'expired', 'payment_failed', 'capture_failed', 'abandoned')
     OR EXISTS (
       SELECT 1 FROM private.card_capture_attempts AS capture
       WHERE capture.payment_attempt_id = v_attempt.id
     )
     OR v_attempt.settlement_state IN ('confirmed', 'reversed') THEN
    RAISE EXCEPTION 'Release failure is not applicable to this payment state.' USING errcode = '22023';
  END IF;
  INSERT INTO private.card_payment_attempt_events (
    payment_attempt_id, idempotency_key, provider_event_id, event_type,
    previous_state, resulting_state, evidence_sha256, facts
  ) VALUES (
    v_attempt.id, v_event_key, p_provider_event_id, 'authorization_release_failed',
    v_attempt.payment_state, v_attempt.payment_state, p_evidence_sha256, v_facts
  );
  UPDATE private.card_payment_attempts AS attempt
     SET financial_resolution_required = true, updated_at = pg_catalog.now()
   WHERE attempt.id = v_attempt.id;
  RETURN QUERY SELECT v_attempt.id, v_attempt.payment_state, false;
END;
$function$;
REVOKE ALL ON FUNCTION private.record_card_authorization_release_failure(uuid, text, text, bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.record_card_authorization_release_failure(uuid, text, text, bigint, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.storenest_payment_create_attempt(
  p_order_id uuid,
  p_provider_reference text,
  p_customer_price_adjustment_cents bigint,
  p_pricing_policy_reference text
)
RETURNS TABLE (
  payment_attempt_id uuid, provider_reference text, amount_cents bigint,
  order_subtotal_cents bigint, customer_price_adjustment_cents bigint,
  current_store_commission_cents bigint, recovered_fee_cents bigint,
  platform_settlement_cents bigint, business_settlement_cents bigint,
  business_subaccount_code text
)
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT * FROM private.create_card_payment_attempt($1, $2, $3, $4);
$function$;

CREATE OR REPLACE FUNCTION public.storenest_payment_record_funds_reserved(
  p_provider_reference text, p_provider_event_id text, p_amount_cents bigint,
  p_currency text, p_expires_at timestamptz, p_evidence_sha256 text
)
RETURNS TABLE (payment_attempt_id uuid, payment_state text, duplicate boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT * FROM private.record_card_funds_reserved($1, $2, $3, $4, $5, $6);
$function$;

CREATE OR REPLACE FUNCTION public.storenest_payment_claim_capture(p_order_id uuid)
RETURNS TABLE (
  decision text, capture_attempt_id uuid, payment_attempt_id uuid,
  provider_reference text, amount_cents bigint, authorization_expires_at timestamptz
)
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT * FROM private.claim_card_capture_after_collection($1);
$function$;

CREATE OR REPLACE FUNCTION public.storenest_payment_record_capture_result(
  p_capture_attempt_id uuid, p_provider_event_id text, p_provider_transaction_id text,
  p_provider_reference text, p_captured_amount_cents bigint, p_currency text,
  p_provider_status text, p_evidence_sha256 text
)
RETURNS TABLE (payment_attempt_id uuid, payment_state text, duplicate boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT * FROM private.record_card_capture_result($1, $2, $3, $4, $5, $6, $7, $8);
$function$;

CREATE OR REPLACE FUNCTION public.storenest_payment_record_capture_uncertainty(
  p_capture_attempt_id uuid, p_transport_outcome text
)
RETURNS TABLE (payment_attempt_id uuid, payment_state text, duplicate boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT * FROM private.record_card_capture_uncertainty($1, $2);
$function$;

CREATE OR REPLACE FUNCTION public.storenest_payment_record_authorization_release(
  p_payment_attempt_id uuid, p_provider_event_id text, p_provider_reference text,
  p_amount_cents bigint, p_currency text, p_evidence_sha256 text
)
RETURNS TABLE (payment_attempt_id uuid, payment_state text, duplicate boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT * FROM private.record_card_authorization_release($1, $2, $3, $4, $5, $6);
$function$;

CREATE OR REPLACE FUNCTION public.storenest_payment_record_release_failure(
  p_payment_attempt_id uuid, p_provider_event_id text, p_provider_reference text,
  p_amount_cents bigint, p_currency text, p_evidence_sha256 text
)
RETURNS TABLE (payment_attempt_id uuid, payment_state text, duplicate boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT * FROM private.record_card_authorization_release_failure($1, $2, $3, $4, $5, $6);
$function$;

CREATE OR REPLACE FUNCTION public.storenest_payment_record_resolution(
  p_payment_attempt_id uuid, p_provider_event_id text, p_provider_reference text,
  p_resolution text, p_amount_cents bigint, p_currency text, p_evidence_sha256 text
)
RETURNS TABLE (payment_attempt_id uuid, payment_state text, duplicate boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT * FROM private.record_card_payment_resolution($1, $2, $3, $4, $5, $6, $7);
$function$;

CREATE OR REPLACE FUNCTION public.storenest_payment_record_settlement_confirmation(
  p_payment_attempt_id uuid, p_provider_event_id text, p_provider_reference text,
  p_provider_transaction_id text, p_capture_amount_cents bigint, p_currency text,
  p_platform_gross_share_cents bigint, p_business_gross_share_cents bigint,
  p_platform_net_settlement_cents bigint, p_business_net_settlement_cents bigint,
  p_reported_processor_fee_cents bigint, p_platform_settlement_id text,
  p_platform_settlement_status text, p_business_settlement_id text,
  p_business_settlement_status text, p_business_subaccount_code text, p_evidence_sha256 text
)
RETURNS TABLE (payment_attempt_id uuid, settlement_state text, duplicate boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT * FROM private.record_card_settlement_confirmation(
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17
  );
$function$;

CREATE OR REPLACE FUNCTION public.storenest_payment_record_settlement_failure(
  p_payment_attempt_id uuid, p_provider_event_id text, p_provider_reference text,
  p_provider_transaction_id text, p_failure_scope text, p_amount_cents bigint,
  p_currency text, p_evidence_sha256 text
)
RETURNS TABLE (payment_attempt_id uuid, settlement_state text, duplicate boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT * FROM private.record_card_settlement_failure($1, $2, $3, $4, $5, $6, $7, $8);
$function$;

CREATE OR REPLACE FUNCTION public.storenest_payment_get_attempt_by_reference(p_reference text)
RETURNS TABLE (
  payment_attempt_id uuid, capture_attempt_id uuid, capture_state text, order_id uuid,
  provider_reference text, payment_state text, settlement_state text,
  payment_amount_cents bigint, order_subtotal_cents bigint,
  customer_price_adjustment_cents bigint, current_store_commission_cents bigint,
  recovered_fee_cents bigint, expected_platform_share_cents bigint,
  expected_business_share_cents bigint, business_subaccount_code text,
  authorization_expires_at timestamptz, provider_transaction_id text,
  captured_at timestamptz
)
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT attempt.id, capture.id, capture.capture_state, attempt.order_id,
         attempt.provider_reference, attempt.payment_state, attempt.settlement_state,
         attempt.payment_amount_cents, attempt.order_subtotal_cents,
         attempt.customer_price_adjustment_cents, attempt.current_store_commission_cents,
         attempt.recovered_fee_cents, attempt.expected_platform_share_cents,
         attempt.expected_business_share_cents, attempt.business_subaccount_code,
         attempt.authorization_expires_at, attempt.provider_transaction_id,
         attempt.captured_at
  FROM private.card_payment_attempts AS attempt
  LEFT JOIN private.card_capture_attempts AS capture ON capture.payment_attempt_id = attempt.id
  WHERE attempt.provider_reference = p_reference
  LIMIT 1;
$function$;

CREATE OR REPLACE FUNCTION public.storenest_payment_get_attempt_by_order(p_order_id uuid)
RETURNS TABLE (
  payment_attempt_id uuid, capture_attempt_id uuid, capture_state text, order_id uuid,
  provider_reference text, payment_state text, settlement_state text,
  payment_amount_cents bigint, order_subtotal_cents bigint,
  customer_price_adjustment_cents bigint, current_store_commission_cents bigint,
  recovered_fee_cents bigint, expected_platform_share_cents bigint,
  expected_business_share_cents bigint, business_subaccount_code text,
  authorization_expires_at timestamptz, provider_transaction_id text,
  captured_at timestamptz
)
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT attempt.id, capture.id, capture.capture_state, attempt.order_id,
         attempt.provider_reference, attempt.payment_state, attempt.settlement_state,
         attempt.payment_amount_cents, attempt.order_subtotal_cents,
         attempt.customer_price_adjustment_cents, attempt.current_store_commission_cents,
         attempt.recovered_fee_cents, attempt.expected_platform_share_cents,
         attempt.expected_business_share_cents, attempt.business_subaccount_code,
         attempt.authorization_expires_at, attempt.provider_transaction_id,
         attempt.captured_at
  FROM private.card_payment_attempts AS attempt
  LEFT JOIN private.card_capture_attempts AS capture ON capture.payment_attempt_id = attempt.id
  WHERE attempt.order_id = p_order_id
  ORDER BY attempt.attempt_number DESC
  LIMIT 1;
$function$;

REVOKE ALL ON FUNCTION public.storenest_payment_create_attempt(uuid, text, bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.storenest_payment_record_funds_reserved(text, text, bigint, text, timestamptz, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.storenest_payment_claim_capture(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.storenest_payment_record_capture_result(uuid, text, text, text, bigint, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.storenest_payment_record_capture_uncertainty(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.storenest_payment_record_authorization_release(uuid, text, text, bigint, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.storenest_payment_record_release_failure(uuid, text, text, bigint, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.storenest_payment_record_resolution(uuid, text, text, text, bigint, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.storenest_payment_record_settlement_confirmation(uuid, text, text, text, bigint, text, bigint, bigint, bigint, bigint, bigint, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.storenest_payment_record_settlement_failure(uuid, text, text, text, text, bigint, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.storenest_payment_get_attempt_by_reference(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.storenest_payment_get_attempt_by_order(uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.storenest_payment_create_attempt(uuid, text, bigint, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.storenest_payment_record_funds_reserved(text, text, bigint, text, timestamptz, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.storenest_payment_claim_capture(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.storenest_payment_record_capture_result(uuid, text, text, text, bigint, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.storenest_payment_record_capture_uncertainty(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.storenest_payment_record_authorization_release(uuid, text, text, bigint, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.storenest_payment_record_release_failure(uuid, text, text, bigint, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.storenest_payment_record_resolution(uuid, text, text, text, bigint, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.storenest_payment_record_settlement_confirmation(uuid, text, text, text, bigint, text, bigint, bigint, bigint, bigint, bigint, text, text, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.storenest_payment_record_settlement_failure(uuid, text, text, text, text, bigint, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.storenest_payment_get_attempt_by_reference(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.storenest_payment_get_attempt_by_order(uuid) TO service_role;

COMMENT ON FUNCTION public.storenest_payment_get_attempt_by_reference(text) IS
  'Service-role-only Paystack lookup. Never grant this RPC to customer, business, or publisher roles.';
COMMENT ON FUNCTION private.guard_card_order_preparation_payment() IS
  'Blocks card preparation before the payment provider has verified reserved funds; Pay on Collection is unchanged.';
