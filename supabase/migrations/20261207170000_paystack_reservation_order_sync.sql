-- Step 6A: synchronize verified Paystack reservation with pending order status.
-- This file is prepared only; do not apply as part of code integration.
CREATE OR REPLACE FUNCTION private.record_card_funds_reserved(
  p_provider_reference text,
  p_provider_event_id text,
  p_amount_cents bigint,
  p_currency text,
  p_expires_at timestamptz,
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
  v_prefix text;
  v_facts jsonb;
BEGIN
  SELECT * INTO v_attempt FROM private.card_payment_attempts
  WHERE provider_reference = p_provider_reference FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Paystack payment reference is unknown.' USING errcode = 'P0002'; END IF;
  IF p_provider_event_id IS NULL OR pg_catalog.btrim(p_provider_event_id) = ''
     OR p_amount_cents IS DISTINCT FROM v_attempt.payment_amount_cents
     OR p_currency IS DISTINCT FROM v_attempt.currency
     OR p_expires_at IS NULL OR p_expires_at <= pg_catalog.now()
     OR p_expires_at > pg_catalog.now() + interval '7 days'
     OR p_evidence_sha256 IS NULL OR p_evidence_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Verified Paystack authorization evidence does not match the order.' USING errcode = '22023';
  END IF;
  v_prefix := 'paystack:' || v_attempt.id::text || ':' || p_provider_event_id;
  v_facts := pg_catalog.jsonb_build_object('amount_cents', p_amount_cents, 'currency', p_currency, 'expires_at', p_expires_at);
  SELECT * INTO v_event FROM private.card_payment_attempt_events
    WHERE idempotency_key = v_prefix || ':reserved';
  IF FOUND THEN
    IF v_event.evidence_sha256 IS DISTINCT FROM p_evidence_sha256 OR v_event.facts IS DISTINCT FROM v_facts THEN
      RAISE EXCEPTION 'Duplicate Paystack event conflicts with the previously recorded evidence.' USING errcode = '23505';
    END IF;
    RETURN QUERY SELECT v_attempt.id, v_attempt.payment_state, true;
    RETURN;
  END IF;
  IF v_attempt.payment_state <> 'awaiting_authorization' THEN
    RAISE EXCEPTION 'Payment attempt is not awaiting authorization.' USING errcode = '22023';
  END IF;

  INSERT INTO private.card_payment_attempt_events (
    payment_attempt_id, idempotency_key, provider_event_id, event_type,
    previous_state, resulting_state, evidence_sha256, facts
  ) VALUES (
    v_attempt.id, v_prefix || ':authorized', p_provider_event_id, 'payment_authorized',
    'awaiting_authorization', 'authorized', p_evidence_sha256, v_facts
  );
  INSERT INTO private.card_payment_attempt_events (
    payment_attempt_id, idempotency_key, provider_event_id, event_type,
    previous_state, resulting_state, evidence_sha256, facts
  ) VALUES (
    v_attempt.id, v_prefix || ':reserved', p_provider_event_id, 'funds_reserved',
    'authorized', 'funds_reserved', p_evidence_sha256, v_facts
  );
  UPDATE private.card_payment_attempts AS attempt
     SET payment_state = 'authorized',
         authorization_expires_at = p_expires_at,
         authorized_at = pg_catalog.now(), updated_at = pg_catalog.now()
   WHERE attempt.id = v_attempt.id;
  UPDATE private.card_payment_attempts AS attempt
     SET payment_state = 'funds_reserved', funds_reserved_at = pg_catalog.now(),
         updated_at = pg_catalog.now()
   WHERE attempt.id = v_attempt.id;
  UPDATE public.storefront_orders AS orders
     SET payment_status = 'pending', updated_at = pg_catalog.now()
   WHERE orders.id = v_attempt.order_id AND orders.payment_method = 'card'
     AND orders.payment_status IN ('unpaid', 'pending', 'failed');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reserved card attempt has no eligible matching order.' USING errcode = '22023';
  END IF;
  RETURN QUERY SELECT v_attempt.id, 'funds_reserved'::text, false;
END;
$function$;
