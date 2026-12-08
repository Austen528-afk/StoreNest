-- Card payment financial controls and Pay on Collection ledger correction.
-- This migration is intentionally staged only. It must be validated against an
-- isolated database before any production application.

CREATE SCHEMA IF NOT EXISTS private;
GRANT USAGE ON SCHEMA private TO service_role;

CREATE TABLE IF NOT EXISTS private.paystack_business_subaccount_mappings (
  business_id uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE RESTRICT,
  subaccount_code text NOT NULL UNIQUE
    CHECK (subaccount_code ~ '^ACCT_[A-Za-z0-9]+$'),
  verification_status text NOT NULL DEFAULT 'pending'
    CHECK (verification_status IN ('pending', 'verified', 'disabled')),
  verification_reference text,
  verified_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT paystack_subaccount_verified_evidence_check CHECK (
    verification_status <> 'verified'
    OR (verification_reference IS NOT NULL AND pg_catalog.btrim(verification_reference) <> '' AND verified_at IS NOT NULL)
  )
);
ALTER TABLE private.paystack_business_subaccount_mappings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.paystack_business_subaccount_mappings FROM PUBLIC, anon, authenticated;

-- Provider cost recovery is not approved yet. Keep the pricing switch explicitly
-- unresolved so server operations cannot create payment attempts by default.
CREATE TABLE IF NOT EXISTS private.card_payment_pricing_policy (
  policy_key text PRIMARY KEY CHECK (policy_key = 'active'),
  status text NOT NULL DEFAULT 'unresolved' CHECK (status IN ('unresolved', 'confirmed')),
  approval_reference text,
  provider_fee_bearer text CHECK (provider_fee_bearer IS NULL OR provider_fee_bearer = 'account'),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT card_payment_pricing_policy_confirmation_check CHECK (
    (status = 'unresolved' AND approval_reference IS NULL AND provider_fee_bearer IS NULL)
    OR (status = 'confirmed' AND NULLIF(pg_catalog.btrim(approval_reference), '') IS NOT NULL
        AND provider_fee_bearer = 'account')
  )
);
INSERT INTO private.card_payment_pricing_policy(policy_key, status)
VALUES ('active', 'unresolved') ON CONFLICT (policy_key) DO NOTHING;
ALTER TABLE private.card_payment_pricing_policy ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.card_payment_pricing_policy FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS private.card_payment_attempts (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.storefront_orders(id) ON DELETE RESTRICT,
  attempt_number integer NOT NULL CHECK (attempt_number > 0),
  provider text NOT NULL DEFAULT 'paystack' CHECK (provider = 'paystack'),
  provider_reference text NOT NULL UNIQUE CHECK (pg_catalog.char_length(provider_reference) BETWEEN 8 AND 100),
  provider_transaction_id text UNIQUE,
  currency text NOT NULL DEFAULT 'ZAR' CHECK (currency = 'ZAR'),
  order_subtotal_cents bigint NOT NULL CHECK (order_subtotal_cents > 0),
  customer_price_adjustment_cents bigint NOT NULL CHECK (customer_price_adjustment_cents > 0),
  payment_amount_cents bigint NOT NULL CHECK (payment_amount_cents > 0),
  current_store_commission_cents bigint NOT NULL CHECK (current_store_commission_cents >= 0),
  recovered_fee_cents bigint NOT NULL DEFAULT 0 CHECK (recovered_fee_cents >= 0),
  expected_platform_share_cents bigint NOT NULL CHECK (expected_platform_share_cents >= 0),
  expected_business_share_cents bigint NOT NULL CHECK (expected_business_share_cents >= 0),
  business_subaccount_code text NOT NULL CHECK (business_subaccount_code ~ '^ACCT_[A-Za-z0-9]+$'),
  payment_state text NOT NULL DEFAULT 'awaiting_authorization' CHECK (payment_state IN (
    'created', 'awaiting_authorization', 'authorized', 'funds_reserved',
    'exchange_confirmed', 'capture_requested', 'capture_ongoing', 'payment_captured',
    'capture_failed', 'payment_failed', 'authorization_released', 'abandoned',
    'expired', 'cancelled', 'refund_pending', 'refunded', 'disputed', 'chargeback'
  )),
  settlement_state text NOT NULL DEFAULT 'not_started' CHECK (settlement_state IN (
    'not_started', 'pending', 'confirmed', 'failed', 'disputed', 'reversed'
  )),
  authorization_expires_at timestamptz,
  authorized_at timestamptz,
  funds_reserved_at timestamptz,
  exchange_confirmed_at timestamptz,
  capture_requested_at timestamptz,
  captured_at timestamptz,
  authorization_released_at timestamptz,
  current_fee_obligation_id uuid REFERENCES private.platform_fee_obligations(id) ON DELETE RESTRICT,
  financial_resolution_required boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT card_payment_attempt_amounts_balance CHECK (
    order_subtotal_cents + customer_price_adjustment_cents = payment_amount_cents
    AND current_store_commission_cents + recovered_fee_cents + customer_price_adjustment_cents = expected_platform_share_cents
    AND current_store_commission_cents + recovered_fee_cents + expected_business_share_cents = order_subtotal_cents
    AND expected_platform_share_cents + expected_business_share_cents = payment_amount_cents
  ),
  CONSTRAINT card_payment_attempt_sequence_unique UNIQUE (order_id, attempt_number)
);
CREATE UNIQUE INDEX IF NOT EXISTS card_payment_one_open_attempt_per_order
  ON private.card_payment_attempts (order_id)
  WHERE payment_state IN (
    'awaiting_authorization', 'authorized', 'funds_reserved', 'exchange_confirmed',
    'capture_requested', 'capture_ongoing', 'payment_captured', 'capture_failed',
    'disputed', 'refund_pending'
  ) OR (payment_state IN ('payment_failed', 'abandoned', 'expired') AND funds_reserved_at IS NOT NULL);
CREATE INDEX IF NOT EXISTS card_payment_attempts_business_settlement_idx
  ON private.card_payment_attempts (settlement_state, created_at);
ALTER TABLE private.card_payment_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.card_payment_attempts FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS private.card_payment_attempt_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payment_attempt_id uuid NOT NULL REFERENCES private.card_payment_attempts(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL UNIQUE,
  provider_event_id text,
  event_type text NOT NULL CHECK (event_type IN (
    'payment_authorized', 'funds_reserved', 'exchange_confirmed',
    'capture_requested', 'capture_ongoing', 'payment_captured', 'capture_failed',
    'payment_failed', 'settlement_pending', 'settlement_failed', 'settlement_confirmed',
    'authorization_released', 'abandoned', 'expired', 'cancelled',
    'refund_pending', 'refunded', 'disputed', 'chargeback', 'capture_uncertain'
  )),
  previous_state text,
  resulting_state text NOT NULL,
  evidence_sha256 text CHECK (evidence_sha256 IS NULL OR evidence_sha256 ~ '^[0-9a-f]{64}$'),
  facts jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_catalog.jsonb_typeof(facts) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
CREATE INDEX IF NOT EXISTS card_payment_attempt_events_attempt_idx
  ON private.card_payment_attempt_events (payment_attempt_id, recorded_at);
ALTER TABLE private.card_payment_attempt_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.card_payment_attempt_events FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS private.card_capture_attempts (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  payment_attempt_id uuid NOT NULL UNIQUE REFERENCES private.card_payment_attempts(id) ON DELETE RESTRICT,
  provider_reference text NOT NULL UNIQUE,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  capture_state text NOT NULL DEFAULT 'requested'
    CHECK (capture_state IN ('requested', 'ongoing', 'captured', 'failed', 'uncertain')),
  provider_transaction_id text UNIQUE,
  provider_event_id text,
  evidence_sha256 text CHECK (evidence_sha256 IS NULL OR evidence_sha256 ~ '^[0-9a-f]{64}$'),
  requested_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  completed_at timestamptz
);
ALTER TABLE private.card_capture_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.card_capture_attempts FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS private.card_payment_settlements (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  payment_attempt_id uuid NOT NULL UNIQUE REFERENCES private.card_payment_attempts(id) ON DELETE RESTRICT,
  current_fee_obligation_id uuid NOT NULL REFERENCES private.platform_fee_obligations(id) ON DELETE RESTRICT,
  provider_event_id text NOT NULL UNIQUE,
  provider_reference text NOT NULL,
  provider_transaction_id text NOT NULL UNIQUE,
  capture_amount_cents bigint NOT NULL CHECK (capture_amount_cents > 0),
  currency text NOT NULL CHECK (currency = 'ZAR'),
  platform_gross_share_cents bigint NOT NULL CHECK (platform_gross_share_cents >= 0),
  business_gross_share_cents bigint NOT NULL CHECK (business_gross_share_cents >= 0),
  platform_net_settlement_cents bigint NOT NULL CHECK (platform_net_settlement_cents >= 0),
  business_net_settlement_cents bigint NOT NULL CHECK (business_net_settlement_cents >= 0),
  reported_processor_fee_cents bigint NOT NULL CHECK (reported_processor_fee_cents >= 0),
  unallocated_settlement_difference_cents bigint NOT NULL CHECK (unallocated_settlement_difference_cents >= 0),
  platform_settlement_id text NOT NULL UNIQUE,
  platform_settlement_status text NOT NULL CHECK (platform_settlement_status = 'success'),
  business_settlement_id text NOT NULL UNIQUE,
  business_settlement_status text NOT NULL CHECK (business_settlement_status = 'success'),
  business_subaccount_code text NOT NULL,
  evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  cost_allocation_status text NOT NULL DEFAULT 'unresolved' CHECK (cost_allocation_status = 'unresolved'),
  confirmed_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT card_payment_settlement_gross_balance CHECK (
    platform_gross_share_cents + business_gross_share_cents = capture_amount_cents
  ),
  CONSTRAINT card_payment_settlement_net_not_over_gross CHECK (
    platform_net_settlement_cents + business_net_settlement_cents <= capture_amount_cents
  ),
  CONSTRAINT card_payment_settlement_difference CHECK (
    unallocated_settlement_difference_cents = capture_amount_cents
      - platform_net_settlement_cents - business_net_settlement_cents
      AND unallocated_settlement_difference_cents = reported_processor_fee_cents
  )
);
ALTER TABLE private.card_payment_settlements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.card_payment_settlements FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS private.fee_recovery_reservations (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  payment_attempt_id uuid NOT NULL REFERENCES private.card_payment_attempts(id) ON DELETE RESTRICT,
  platform_fee_obligation_id uuid NOT NULL REFERENCES private.platform_fee_obligations(id) ON DELETE RESTRICT,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  reservation_state text NOT NULL DEFAULT 'reserved'
    CHECK (reservation_state IN ('reserved', 'collected', 'released')),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  resolved_at timestamptz,
  settlement_id uuid REFERENCES private.card_payment_settlements(id) ON DELETE RESTRICT,
  UNIQUE (payment_attempt_id, platform_fee_obligation_id),
  CONSTRAINT fee_recovery_reservation_resolution_check CHECK (
    (reservation_state = 'reserved' AND resolved_at IS NULL AND settlement_id IS NULL)
    OR (reservation_state = 'released' AND resolved_at IS NOT NULL AND settlement_id IS NULL)
    OR (reservation_state = 'collected' AND resolved_at IS NOT NULL AND settlement_id IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS fee_recovery_reservations_obligation_state_idx
  ON private.fee_recovery_reservations (platform_fee_obligation_id, reservation_state);
ALTER TABLE private.fee_recovery_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.fee_recovery_reservations FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS private.platform_fee_ledger_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_key text NOT NULL UNIQUE,
  platform_fee_obligation_id uuid NOT NULL REFERENCES private.platform_fee_obligations(id) ON DELETE RESTRICT,
  payment_attempt_id uuid REFERENCES private.card_payment_attempts(id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (event_type IN (
    'poc_obligation_created', 'card_obligation_created', 'recovery_reserved',
    'recovery_released', 'fee_collection_confirmed'
  )),
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  evidence_sha256 text CHECK (evidence_sha256 IS NULL OR evidence_sha256 ~ '^[0-9a-f]{64}$'),
  facts jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_catalog.jsonb_typeof(facts) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
CREATE INDEX IF NOT EXISTS platform_fee_ledger_events_obligation_idx
  ON private.platform_fee_ledger_events (platform_fee_obligation_id, recorded_at);
ALTER TABLE private.platform_fee_ledger_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.platform_fee_ledger_events FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.reject_financial_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Financial history is append-only.' USING errcode = '55000';
END;
$function$;
REVOKE ALL ON FUNCTION private.reject_financial_history_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS card_payment_attempt_events_append_only ON private.card_payment_attempt_events;
CREATE TRIGGER card_payment_attempt_events_append_only
  BEFORE UPDATE OR DELETE ON private.card_payment_attempt_events
  FOR EACH ROW EXECUTE FUNCTION private.reject_financial_history_mutation();
DROP TRIGGER IF EXISTS platform_fee_ledger_events_append_only ON private.platform_fee_ledger_events;
CREATE TRIGGER platform_fee_ledger_events_append_only
  BEFORE UPDATE OR DELETE ON private.platform_fee_ledger_events
  FOR EACH ROW EXECUTE FUNCTION private.reject_financial_history_mutation();
DROP TRIGGER IF EXISTS card_payment_settlements_append_only ON private.card_payment_settlements;
CREATE TRIGGER card_payment_settlements_append_only
  BEFORE UPDATE OR DELETE ON private.card_payment_settlements
  FOR EACH ROW EXECUTE FUNCTION private.reject_financial_history_mutation();

CREATE OR REPLACE FUNCTION private.guard_card_payment_state_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF NEW.payment_state IS DISTINCT FROM OLD.payment_state AND NOT (
    (OLD.payment_state = 'awaiting_authorization' AND NEW.payment_state IN ('authorized', 'payment_failed', 'abandoned', 'expired', 'cancelled', 'disputed'))
    OR (OLD.payment_state = 'authorized' AND NEW.payment_state IN ('funds_reserved', 'payment_failed', 'expired', 'cancelled', 'disputed'))
    OR (OLD.payment_state = 'funds_reserved' AND NEW.payment_state IN ('exchange_confirmed', 'authorization_released', 'payment_failed', 'abandoned', 'expired', 'disputed'))
    OR (OLD.payment_state = 'exchange_confirmed' AND NEW.payment_state IN ('capture_requested', 'disputed'))
    OR (OLD.payment_state = 'capture_requested' AND NEW.payment_state IN ('capture_ongoing', 'payment_captured', 'capture_failed', 'payment_failed', 'disputed'))
    OR (OLD.payment_state = 'capture_ongoing' AND NEW.payment_state IN ('payment_captured', 'capture_failed', 'payment_failed', 'disputed'))
    OR (OLD.payment_state = 'capture_failed' AND NEW.payment_state IN ('authorization_released', 'payment_failed', 'disputed'))
    OR (OLD.payment_state = 'abandoned' AND NEW.payment_state IN ('authorization_released', 'disputed'))
    OR (OLD.payment_state = 'payment_captured' AND NEW.payment_state IN ('refund_pending', 'refunded', 'disputed', 'chargeback'))
    OR (OLD.payment_state = 'refund_pending' AND NEW.payment_state IN ('refunded', 'disputed', 'chargeback'))
    OR (OLD.payment_state = 'disputed' AND NEW.payment_state IN ('refund_pending', 'refunded', 'chargeback'))
    OR (OLD.payment_state = 'chargeback' AND NEW.payment_state = 'refunded')
    OR (OLD.payment_state = 'expired' AND NEW.payment_state IN ('authorization_released', 'disputed'))
    OR (OLD.payment_state = 'payment_failed' AND NEW.payment_state IN ('authorization_released', 'disputed'))
  ) THEN
    RAISE EXCEPTION 'Invalid card payment state transition: % -> %.', OLD.payment_state, NEW.payment_state
      USING errcode = '22023';
  END IF;

  IF NEW.settlement_state IS DISTINCT FROM OLD.settlement_state AND NOT (
    (OLD.settlement_state = 'not_started' AND NEW.settlement_state IN ('pending', 'failed', 'disputed'))
    OR (OLD.settlement_state = 'pending' AND NEW.settlement_state IN ('confirmed', 'failed', 'disputed', 'reversed'))
    OR (OLD.settlement_state = 'failed' AND NEW.settlement_state IN ('pending', 'confirmed', 'disputed', 'reversed'))
    OR (OLD.settlement_state = 'confirmed' AND NEW.settlement_state IN ('disputed', 'reversed'))
    OR (OLD.settlement_state = 'disputed' AND NEW.settlement_state IN ('confirmed', 'reversed'))
  ) THEN
    RAISE EXCEPTION 'Invalid card settlement state transition: % -> %.', OLD.settlement_state, NEW.settlement_state
      USING errcode = '22023';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.guard_card_payment_state_transition() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS card_payment_state_transition_guard ON private.card_payment_attempts;
CREATE TRIGGER card_payment_state_transition_guard
  BEFORE UPDATE OF payment_state, settlement_state ON private.card_payment_attempts
  FOR EACH ROW EXECUTE FUNCTION private.guard_card_payment_state_transition();

CREATE OR REPLACE FUNCTION private.guard_platform_fee_collection_evidence()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_delta_cents bigint;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.amount_collected < OLD.amount_collected THEN
    RAISE EXCEPTION 'Collected StoreNest fees cannot be reduced outside an approved financial resolution.'
      USING errcode = '23514';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.amount_collected > OLD.amount_collected THEN
    v_delta_cents := pg_catalog.round((NEW.amount_collected - OLD.amount_collected) * 100)::bigint;
    IF NOT EXISTS (
      SELECT 1
      FROM private.card_payment_settlements AS settlement
      WHERE settlement.current_fee_obligation_id = NEW.id
        AND settlement.platform_gross_share_cents >= v_delta_cents
    ) AND NOT EXISTS (
      SELECT 1
      FROM private.fee_recovery_reservations AS reservation
      JOIN private.card_payment_settlements AS settlement
        ON settlement.payment_attempt_id = reservation.payment_attempt_id
      WHERE reservation.platform_fee_obligation_id = NEW.id
        AND reservation.reservation_state = 'reserved'
        AND reservation.amount_cents = v_delta_cents
    ) THEN
      RAISE EXCEPTION 'A StoreNest fee can be recognized as collected only against verified settlement evidence.'
        USING errcode = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.guard_platform_fee_collection_evidence() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS platform_fee_collection_requires_settlement ON private.platform_fee_obligations;
CREATE TRIGGER platform_fee_collection_requires_settlement
  BEFORE UPDATE OF amount_collected ON private.platform_fee_obligations
  FOR EACH ROW EXECUTE FUNCTION private.guard_platform_fee_collection_evidence();

CREATE OR REPLACE FUNCTION private.guard_card_order_paid_evidence()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.payment_method = 'card' AND NEW.payment_status = 'paid' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM private.card_payment_attempts AS attempt
      WHERE attempt.order_id = NEW.id
        AND attempt.payment_state IN ('payment_captured', 'refund_pending', 'refunded', 'disputed', 'chargeback')
        AND attempt.provider_transaction_id IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'A card order cannot be marked paid without verified provider capture evidence.'
        USING errcode = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.guard_card_order_paid_evidence() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS storefront_card_paid_requires_verified_capture ON public.storefront_orders;
CREATE TRIGGER storefront_card_paid_requires_verified_capture
  BEFORE INSERT OR UPDATE OF payment_status ON public.storefront_orders
  FOR EACH ROW EXECUTE FUNCTION private.guard_card_order_paid_evidence();

-- Fix the existing cash-confirmation call target. Every qualifying Pay on
-- Collection transaction creates StoreNest's 5% obligation, with or without a
-- publisher referral. Only referred owners receive a publisher commission.
CREATE OR REPLACE FUNCTION private.record_storefront_order_publisher_commission(p_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_business_id uuid;
  v_owner_id uuid;
  v_publisher_id uuid;
  v_business_name text;
  v_order_amount numeric(12,2);
  v_payment_method text;
  v_payment_status text;
  v_order_status text;
  v_fee_rate numeric(5,4) := 0.0500;
  v_publisher_rate numeric(5,4) := 0.1500;
  v_fee_amount numeric(12,2);
  v_commission_amount numeric(12,2);
  v_fee_id uuid;
  v_fee_status text;
  v_amount_collected numeric(12,2);
  v_existing_owner_id uuid;
  v_existing_business_id uuid;
  v_existing_publisher_id uuid;
  v_existing_order_amount numeric(12,2);
  v_existing_fee_rate numeric(5,4);
  v_existing_fee_amount numeric(12,2);
  v_existing_commission private.publisher_commissions%ROWTYPE;
BEGIN
  SELECT order_row.business_id,
         business_row.owner_id,
         owner_profile.referred_by_publisher_id,
         business_row.name,
         order_row.subtotal,
         order_row.payment_method,
         order_row.payment_status,
         order_row.status
    INTO v_business_id, v_owner_id, v_publisher_id, v_business_name,
         v_order_amount, v_payment_method, v_payment_status, v_order_status
  FROM public.storefront_orders AS order_row
  JOIN public.businesses AS business_row ON business_row.id = order_row.business_id
  LEFT JOIN public.business_owner_profiles AS owner_profile ON owner_profile.user_id = business_row.owner_id
  WHERE order_row.id = p_order_id
  FOR UPDATE OF order_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found while recording StoreNest fees.' USING errcode = 'P0002';
  END IF;
  IF v_payment_method IS DISTINCT FROM 'pay_on_collection'
     OR v_payment_status IS DISTINCT FROM 'paid'
     OR v_order_status IS DISTINCT FROM 'completed' THEN
    RETURN;
  END IF;
  IF v_order_amount IS NULL OR v_order_amount <= 0 THEN
    RAISE EXCEPTION 'A completed cash order must have a positive validated subtotal.' USING errcode = '22023';
  END IF;

  -- Serializes new cash obligations with card recovery reservations for this business.
  PERFORM 1 FROM public.businesses AS business_row
   WHERE business_row.id = v_business_id
   FOR UPDATE;

  v_order_amount := pg_catalog.round(v_order_amount, 2);
  v_fee_amount := pg_catalog.round(v_order_amount * v_fee_rate, 2);
  v_business_name := COALESCE(NULLIF(pg_catalog.btrim(v_business_name), ''), 'StoreNest business');

  INSERT INTO private.platform_fee_obligations (
    source_order_id, source_test_transaction_id, business_owner_user_id, business_id,
    publisher_id, business_name_snapshot, order_amount, platform_fee_rate,
    platform_fee_amount, amount_collected, fee_status, is_test
  ) VALUES (
    p_order_id, NULL, v_owner_id, v_business_id, v_publisher_id, v_business_name,
    v_order_amount, v_fee_rate, v_fee_amount, 0, 'outstanding', false
  ) ON CONFLICT (source_order_id) DO NOTHING;

  SELECT fee.id, fee.fee_status, fee.amount_collected,
         fee.business_owner_user_id, fee.business_id, fee.publisher_id,
         fee.order_amount, fee.platform_fee_rate, fee.platform_fee_amount
    INTO v_fee_id, v_fee_status, v_amount_collected,
         v_existing_owner_id, v_existing_business_id, v_existing_publisher_id,
         v_existing_order_amount, v_existing_fee_rate, v_existing_fee_amount
  FROM private.platform_fee_obligations AS fee
  WHERE fee.source_order_id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'StoreNest fee obligation could not be recorded.' USING errcode = '23514';
  END IF;
  IF v_existing_owner_id IS DISTINCT FROM v_owner_id
     OR v_existing_business_id IS DISTINCT FROM v_business_id
     OR v_existing_publisher_id IS DISTINCT FROM v_publisher_id
     OR EXISTS (
       SELECT 1 FROM private.platform_fee_obligations AS fee
       WHERE fee.id = v_fee_id AND fee.business_name_snapshot IS DISTINCT FROM v_business_name
     )
     OR v_existing_order_amount IS DISTINCT FROM v_order_amount
     OR v_existing_fee_rate IS DISTINCT FROM v_fee_rate
     OR v_existing_fee_amount IS DISTINCT FROM v_fee_amount THEN
    RAISE EXCEPTION 'Existing Pay on Collection fee obligation differs from the validated order; controlled reconciliation is required.'
      USING errcode = '23514';
  END IF;
  IF v_publisher_id IS NOT NULL THEN
    v_commission_amount := pg_catalog.round(v_fee_amount * v_publisher_rate, 2);
    INSERT INTO private.publisher_commissions (
      platform_fee_obligation_id, source_order_id, source_test_transaction_id,
      publisher_id, business_owner_user_id, business_id, business_name_snapshot,
      payment_method, commission_rate, commission_amount, status, is_test, earned_at
    ) VALUES (
      v_fee_id, p_order_id, NULL, v_publisher_id, v_owner_id, v_business_id,
      v_business_name, 'pay_on_collection', v_publisher_rate, v_commission_amount,
      CASE WHEN v_fee_status = 'collected' AND v_amount_collected = v_fee_amount THEN 'earned' ELSE 'pending' END,
      false,
      CASE WHEN v_fee_status = 'collected' AND v_amount_collected = v_fee_amount THEN pg_catalog.now() ELSE NULL END
    ) ON CONFLICT DO NOTHING;
    SELECT commission.* INTO v_existing_commission
    FROM private.publisher_commissions AS commission
    WHERE commission.platform_fee_obligation_id = v_fee_id
    FOR UPDATE;
    IF NOT FOUND
       OR v_existing_commission.source_order_id IS DISTINCT FROM p_order_id
       OR v_existing_commission.source_test_transaction_id IS NOT NULL
       OR v_existing_commission.publisher_id IS DISTINCT FROM v_publisher_id
       OR v_existing_commission.business_owner_user_id IS DISTINCT FROM v_owner_id
       OR v_existing_commission.business_id IS DISTINCT FROM v_business_id
       OR v_existing_commission.payment_method IS DISTINCT FROM 'pay_on_collection'
       OR v_existing_commission.commission_rate IS DISTINCT FROM v_publisher_rate
       OR v_existing_commission.commission_amount IS DISTINCT FROM v_commission_amount
       OR v_existing_commission.is_test IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Existing publisher compensation differs from the eligible fee; controlled reconciliation is required.'
        USING errcode = '23514';
    END IF;
    IF v_fee_status = 'collected' AND v_amount_collected = v_fee_amount
       AND v_existing_commission.status = 'pending' THEN
      UPDATE private.publisher_commissions AS commission
         SET status = 'earned', earned_at = pg_catalog.now()
       WHERE commission.id = v_existing_commission.id;
    END IF;
  END IF;

  INSERT INTO private.platform_fee_ledger_events (
    event_key, platform_fee_obligation_id, event_type, amount_cents, facts
  ) VALUES (
    'poc-order:' || p_order_id::text || ':obligation', v_fee_id,
    'poc_obligation_created', pg_catalog.round(v_fee_amount * 100)::bigint,
    pg_catalog.jsonb_build_object('publisher_attributed', v_publisher_id IS NOT NULL, 'fee_status', v_fee_status)
  ) ON CONFLICT (event_key) DO NOTHING;
END;
$function$;
REVOKE ALL ON FUNCTION private.record_storefront_order_publisher_commission(uuid) FROM PUBLIC, anon, authenticated;

-- Disable the legacy card trigger. A browser-visible paid/completed state is
-- no longer allowed to create a collected fee or an earned publisher record.
DROP TRIGGER IF EXISTS storefront_card_commission_on_confirmation ON public.storefront_orders;
DROP FUNCTION IF EXISTS private.record_completed_card_order_financials();

CREATE OR REPLACE FUNCTION private.create_card_payment_attempt(
  p_order_id uuid,
  p_provider_reference text,
  p_customer_price_adjustment_cents bigint,
  p_pricing_policy_reference text
)
RETURNS TABLE (
  payment_attempt_id uuid,
  provider_reference text,
  amount_cents bigint,
  order_subtotal_cents bigint,
  customer_price_adjustment_cents bigint,
  current_store_commission_cents bigint,
  recovered_fee_cents bigint,
  platform_settlement_cents bigint,
  business_settlement_cents bigint,
  business_subaccount_code text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.storefront_orders%ROWTYPE;
  v_owner_id uuid;
  v_business_name text;
  v_subaccount private.paystack_business_subaccount_mappings%ROWTYPE;
  v_pricing_policy private.card_payment_pricing_policy%ROWTYPE;
  v_attempt_id uuid;
  v_attempt_number integer;
  v_amount_cents bigint;
  v_order_subtotal_cents bigint;
  v_current_fee_cents bigint;
  v_recovery_budget_cents bigint;
  v_recovered_cents bigint := 0;
  v_reserved_cents bigint;
  v_available_cents bigint;
  v_reserve_cents bigint;
  v_fee record;
BEGIN
  IF p_provider_reference IS NULL OR p_provider_reference !~ '^[A-Za-z0-9.=-]{8,100}$' THEN
    RAISE EXCEPTION 'Invalid server-generated Paystack reference.' USING errcode = '22023';
  END IF;
  IF p_customer_price_adjustment_cents IS NULL OR p_customer_price_adjustment_cents <= 0
     OR p_pricing_policy_reference IS NULL OR pg_catalog.btrim(p_pricing_policy_reference) = '' THEN
    RAISE EXCEPTION 'An approved customer processing-cost pricing policy is required.' USING errcode = '22023';
  END IF;
  SELECT policy.* INTO v_pricing_policy
  FROM private.card_payment_pricing_policy AS policy
  WHERE policy.policy_key = 'active'
  FOR SHARE;
  IF NOT FOUND OR v_pricing_policy.status <> 'confirmed'
     OR v_pricing_policy.approval_reference IS DISTINCT FROM p_pricing_policy_reference
     OR v_pricing_policy.provider_fee_bearer <> 'account' THEN
    RAISE EXCEPTION 'Customer pricing and Paystack fee allocation remain unresolved.' USING errcode = '22023';
  END IF;

  SELECT order_row.* INTO v_order
  FROM public.storefront_orders AS order_row
  WHERE order_row.id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Card order not found.' USING errcode = 'P0002';
  END IF;
  IF v_order.payment_method IS DISTINCT FROM 'card'
     OR v_order.status NOT IN ('new', 'accepted', 'preparing', 'prepared', 'ready')
     OR v_order.payment_status NOT IN ('unpaid', 'pending', 'failed')
     OR v_order.subtotal <= 0 THEN
    RAISE EXCEPTION 'Order is not eligible for a new card authorization.' USING errcode = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM private.card_payment_attempts AS existing_attempt
    WHERE existing_attempt.order_id = p_order_id
      AND (
        existing_attempt.payment_state IN (
        'awaiting_authorization', 'authorized', 'funds_reserved', 'exchange_confirmed',
        'capture_requested', 'capture_ongoing', 'payment_captured', 'capture_failed',
        'disputed', 'refund_pending'
        ) OR (existing_attempt.payment_state IN ('payment_failed', 'abandoned', 'expired')
              AND existing_attempt.funds_reserved_at IS NOT NULL)
      )
  ) THEN
    RAISE EXCEPTION 'This order already has an active or unresolved card attempt.' USING errcode = '23505';
  END IF;

  SELECT business_row.owner_id, business_row.name
    INTO v_owner_id, v_business_name
  FROM public.businesses AS business_row
  WHERE business_row.id = v_order.business_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order business not found.' USING errcode = 'P0002';
  END IF;

  SELECT mapping.* INTO v_subaccount
  FROM private.paystack_business_subaccount_mappings AS mapping
  WHERE mapping.business_id = v_order.business_id
    AND mapping.verification_status = 'verified'
    AND mapping.verified_at IS NOT NULL
    AND NULLIF(pg_catalog.btrim(mapping.verification_reference), '') IS NOT NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Business Paystack subaccount mapping is not verified.' USING errcode = '22023';
  END IF;

  v_order_subtotal_cents := pg_catalog.round(v_order.subtotal * 100)::bigint;
  IF v_order_subtotal_cents < 100
     OR p_customer_price_adjustment_cents > 100000000 - v_order_subtotal_cents THEN
    RAISE EXCEPTION 'Validated customer price is outside the supported card range.' USING errcode = '22023';
  END IF;
  v_amount_cents := v_order_subtotal_cents + p_customer_price_adjustment_cents;
  v_current_fee_cents := pg_catalog.round(v_order.subtotal * 5)::bigint;
  IF v_current_fee_cents > v_order_subtotal_cents THEN
    RAISE EXCEPTION 'Validated order amount is outside the supported card range.' USING errcode = '22023';
  END IF;
  v_recovery_budget_cents := v_order_subtotal_cents - v_current_fee_cents;
  SELECT COALESCE(pg_catalog.max(attempt.attempt_number), 0) + 1 INTO v_attempt_number
  FROM private.card_payment_attempts AS attempt WHERE attempt.order_id = p_order_id;

  INSERT INTO private.card_payment_attempts (
    order_id, attempt_number, provider_reference, order_subtotal_cents,
    customer_price_adjustment_cents, payment_amount_cents,
    current_store_commission_cents, recovered_fee_cents,
    expected_platform_share_cents, expected_business_share_cents,
    business_subaccount_code
  ) VALUES (
    p_order_id, v_attempt_number, p_provider_reference, v_order_subtotal_cents,
    p_customer_price_adjustment_cents, v_amount_cents,
    v_current_fee_cents, 0, v_current_fee_cents + p_customer_price_adjustment_cents, v_recovery_budget_cents,
    v_subaccount.subaccount_code
  ) RETURNING id INTO v_attempt_id;

  -- Lock every prior obligation in a stable order. The business row lock above
  -- also prevents a concurrent order from creating a phantom reservation set.
  FOR v_fee IN
    SELECT fee.id, fee.platform_fee_amount, fee.amount_collected
    FROM private.platform_fee_obligations AS fee
    WHERE fee.business_id = v_order.business_id
      AND fee.is_test = false
      AND fee.fee_status = 'outstanding'
      AND fee.amount_collected < fee.platform_fee_amount
    ORDER BY fee.created_at, fee.id
    FOR UPDATE
  LOOP
    EXIT WHEN v_recovery_budget_cents <= 0;
    SELECT COALESCE(pg_catalog.sum(reservation.amount_cents), 0)::bigint
      INTO v_reserved_cents
    FROM private.fee_recovery_reservations AS reservation
    WHERE reservation.platform_fee_obligation_id = v_fee.id
      AND reservation.reservation_state = 'reserved';
    v_available_cents := pg_catalog.round((v_fee.platform_fee_amount - v_fee.amount_collected) * 100)::bigint
      - v_reserved_cents;
    IF v_available_cents <= 0 THEN
      CONTINUE;
    END IF;
    v_reserve_cents := LEAST(v_available_cents, v_recovery_budget_cents);
    INSERT INTO private.fee_recovery_reservations (
      payment_attempt_id, platform_fee_obligation_id, amount_cents
    ) VALUES (v_attempt_id, v_fee.id, v_reserve_cents);
    INSERT INTO private.platform_fee_ledger_events (
      event_key, platform_fee_obligation_id, payment_attempt_id,
      event_type, amount_cents, facts
    ) VALUES (
      'reserve:' || v_attempt_id::text || ':' || v_fee.id::text,
      v_fee.id, v_attempt_id, 'recovery_reserved', v_reserve_cents,
      pg_catalog.jsonb_build_object('state', 'reserved')
    );
    v_recovered_cents := v_recovered_cents + v_reserve_cents;
    v_recovery_budget_cents := v_recovery_budget_cents - v_reserve_cents;
  END LOOP;

  UPDATE private.card_payment_attempts AS attempt
     SET recovered_fee_cents = v_recovered_cents,
         expected_platform_share_cents = v_current_fee_cents + v_recovered_cents + p_customer_price_adjustment_cents,
         expected_business_share_cents = v_order_subtotal_cents - v_current_fee_cents - v_recovered_cents,
         updated_at = pg_catalog.now()
   WHERE attempt.id = v_attempt_id;

  RETURN QUERY SELECT v_attempt_id, p_provider_reference, v_amount_cents,
    v_order_subtotal_cents, p_customer_price_adjustment_cents,
    v_current_fee_cents, v_recovered_cents,
    v_current_fee_cents + v_recovered_cents + p_customer_price_adjustment_cents,
    v_order_subtotal_cents - v_current_fee_cents - v_recovered_cents,
    v_subaccount.subaccount_code;
END;
$function$;
REVOKE ALL ON FUNCTION private.create_card_payment_attempt(uuid, text, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.create_card_payment_attempt(uuid, text, bigint, text) TO service_role;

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
  RETURN QUERY SELECT v_attempt.id, 'funds_reserved'::text, false;
END;
$function$;
REVOKE ALL ON FUNCTION private.record_card_funds_reserved(text, text, bigint, text, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.record_card_funds_reserved(text, text, bigint, text, timestamptz, text) TO service_role;

CREATE OR REPLACE FUNCTION private.claim_card_capture_after_collection(p_order_id uuid)
RETURNS TABLE (
  decision text,
  capture_attempt_id uuid,
  payment_attempt_id uuid,
  provider_reference text,
  amount_cents bigint,
  authorization_expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.storefront_orders%ROWTYPE;
  v_attempt private.card_payment_attempts%ROWTYPE;
  v_pin_consumed_at timestamptz;
  v_capture private.card_capture_attempts%ROWTYPE;
  v_capture_id uuid;
  v_facts jsonb;
BEGIN
  SELECT * INTO v_order FROM public.storefront_orders
   WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR v_order.payment_method <> 'card' OR v_order.status <> 'completed' THEN
    RETURN QUERY SELECT 'not_eligible'::text, NULL::uuid, NULL::uuid, NULL::text, NULL::bigint, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT pin.consumed_at INTO v_pin_consumed_at
  FROM storenest_private.storefront_order_collection_pins AS pin
  WHERE pin.order_id = p_order_id FOR UPDATE;
  IF v_pin_consumed_at IS NULL THEN
    RETURN QUERY SELECT 'not_eligible'::text, NULL::uuid, NULL::uuid, NULL::text, NULL::bigint, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT * INTO v_attempt FROM private.card_payment_attempts AS attempt
  WHERE attempt.order_id = p_order_id
    AND attempt.payment_state IN ('funds_reserved', 'exchange_confirmed', 'capture_requested', 'capture_ongoing')
  ORDER BY attempt.attempt_number DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_eligible'::text, NULL::uuid, NULL::uuid, NULL::text, NULL::bigint, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT * INTO v_capture FROM private.card_capture_attempts AS capture
   WHERE capture.payment_attempt_id = v_attempt.id FOR UPDATE;
  IF FOUND THEN
    RETURN QUERY SELECT 'duplicate'::text, v_capture.id, v_attempt.id,
      v_attempt.provider_reference, v_capture.amount_cents, v_attempt.authorization_expires_at;
    RETURN;
  END IF;
  IF v_attempt.payment_state <> 'funds_reserved'
     OR v_attempt.authorization_expires_at IS NULL
     OR v_attempt.authorization_expires_at <= pg_catalog.now()
     OR pg_catalog.round(v_order.subtotal * 100)::bigint <> v_attempt.order_subtotal_cents
     OR v_attempt.order_subtotal_cents + v_attempt.customer_price_adjustment_cents <> v_attempt.payment_amount_cents
     OR v_order.payment_status = 'paid' THEN
    RETURN QUERY SELECT 'not_eligible'::text, NULL::uuid, v_attempt.id,
      v_attempt.provider_reference, v_attempt.payment_amount_cents, v_attempt.authorization_expires_at;
    RETURN;
  END IF;

  v_facts := pg_catalog.jsonb_build_object('order_id', p_order_id, 'pin_consumed_at', v_pin_consumed_at);
  INSERT INTO private.card_payment_attempt_events (
    payment_attempt_id, idempotency_key, event_type, previous_state,
    resulting_state, facts
  ) VALUES (
    v_attempt.id, 'exchange:' || v_attempt.id::text, 'exchange_confirmed',
    'funds_reserved', 'exchange_confirmed', v_facts
  );
  UPDATE private.card_payment_attempts AS attempt
     SET payment_state = 'exchange_confirmed', exchange_confirmed_at = v_pin_consumed_at,
         updated_at = pg_catalog.now()
   WHERE attempt.id = v_attempt.id;

  INSERT INTO private.card_capture_attempts (
    payment_attempt_id, provider_reference, amount_cents
  ) VALUES (v_attempt.id, v_attempt.provider_reference, v_attempt.payment_amount_cents)
  RETURNING id INTO v_capture_id;
  INSERT INTO private.card_payment_attempt_events (
    payment_attempt_id, idempotency_key, event_type, previous_state,
    resulting_state, facts
  ) VALUES (
    v_attempt.id, 'capture-request:' || v_attempt.id::text, 'capture_requested',
    'exchange_confirmed', 'capture_requested',
    pg_catalog.jsonb_build_object('capture_attempt_id', v_capture_id, 'amount_cents', v_attempt.payment_amount_cents)
  );
  UPDATE private.card_payment_attempts AS attempt
     SET payment_state = 'capture_requested', capture_requested_at = pg_catalog.now(),
         updated_at = pg_catalog.now()
   WHERE attempt.id = v_attempt.id;
  RETURN QUERY SELECT 'claimed'::text, v_capture_id, v_attempt.id,
    v_attempt.provider_reference, v_attempt.payment_amount_cents, v_attempt.authorization_expires_at;
END;
$function$;
REVOKE ALL ON FUNCTION private.claim_card_capture_after_collection(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.claim_card_capture_after_collection(uuid) TO service_role;

CREATE OR REPLACE FUNCTION private.record_card_capture_result(
  p_capture_attempt_id uuid,
  p_provider_event_id text,
  p_provider_transaction_id text,
  p_provider_reference text,
  p_captured_amount_cents bigint,
  p_currency text,
  p_provider_status text,
  p_evidence_sha256 text
)
RETURNS TABLE (payment_attempt_id uuid, payment_state text, duplicate boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_capture private.card_capture_attempts%ROWTYPE;
  v_attempt private.card_payment_attempts%ROWTYPE;
  v_order public.storefront_orders%ROWTYPE;
  v_event private.card_payment_attempt_events%ROWTYPE;
  v_event_key text;
  v_next_state text;
  v_facts jsonb;
BEGIN
  SELECT * INTO v_capture FROM private.card_capture_attempts
   WHERE id = p_capture_attempt_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Capture attempt not found.' USING errcode = 'P0002'; END IF;
  SELECT * INTO v_attempt FROM private.card_payment_attempts
   WHERE id = v_capture.payment_attempt_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Card payment attempt not found.' USING errcode = 'P0002'; END IF;
  SELECT * INTO v_order FROM public.storefront_orders
   WHERE id = v_attempt.order_id FOR UPDATE;
  SELECT * INTO v_capture FROM private.card_capture_attempts
   WHERE id = p_capture_attempt_id FOR UPDATE;
  SELECT * INTO v_attempt FROM private.card_payment_attempts
   WHERE id = v_capture.payment_attempt_id FOR UPDATE;
  IF p_provider_event_id IS NULL OR pg_catalog.btrim(p_provider_event_id) = ''
     OR (p_provider_status = 'captured'
         AND (p_provider_transaction_id IS NULL OR pg_catalog.btrim(p_provider_transaction_id) = ''))
     OR p_provider_reference IS DISTINCT FROM v_attempt.provider_reference
     OR p_captured_amount_cents IS DISTINCT FROM v_capture.amount_cents
     OR p_captured_amount_cents IS DISTINCT FROM v_attempt.payment_amount_cents
     OR p_currency IS DISTINCT FROM v_attempt.currency
     OR p_provider_status IS NULL OR p_provider_status NOT IN ('captured', 'ongoing', 'failed')
     OR p_evidence_sha256 IS NULL OR p_evidence_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Verified Paystack capture evidence does not match the authorized order.' USING errcode = '22023';
  END IF;
  v_event_key := 'paystack:' || v_attempt.id::text || ':' || p_provider_event_id || ':capture';
  v_facts := pg_catalog.jsonb_build_object(
    'reference', p_provider_reference, 'transaction_id', p_provider_transaction_id,
    'amount_cents', p_captured_amount_cents, 'currency', p_currency, 'status', p_provider_status
  );
  SELECT * INTO v_event FROM private.card_payment_attempt_events WHERE idempotency_key = v_event_key;
  IF FOUND THEN
    IF v_event.evidence_sha256 IS DISTINCT FROM p_evidence_sha256 OR v_event.facts IS DISTINCT FROM v_facts THEN
      RAISE EXCEPTION 'Duplicate capture event conflicts with the recorded evidence.' USING errcode = '23505';
    END IF;
    RETURN QUERY SELECT v_attempt.id, v_attempt.payment_state, true;
    RETURN;
  END IF;
  IF v_attempt.payment_state = 'payment_captured' THEN
    IF p_provider_status <> 'captured'
       OR v_attempt.provider_transaction_id IS DISTINCT FROM p_provider_transaction_id THEN
      RAISE EXCEPTION 'A captured payment received a conflicting provider outcome.' USING errcode = '23505';
    END IF;
    INSERT INTO private.card_payment_attempt_events (
      payment_attempt_id, idempotency_key, provider_event_id, event_type,
      previous_state, resulting_state, evidence_sha256, facts
    ) VALUES (
      v_attempt.id, v_event_key, p_provider_event_id, 'payment_captured',
      'payment_captured', 'payment_captured', p_evidence_sha256, v_facts
    );
    RETURN QUERY SELECT v_attempt.id, v_attempt.payment_state, true;
    RETURN;
  END IF;
  IF v_attempt.payment_state NOT IN ('capture_requested', 'capture_ongoing')
     OR (v_attempt.provider_transaction_id IS NOT NULL
         AND v_attempt.provider_transaction_id IS DISTINCT FROM p_provider_transaction_id) THEN
    RAISE EXCEPTION 'Capture attempt is not awaiting a verified provider outcome.' USING errcode = '22023';
  END IF;

  IF p_provider_status = 'captured' THEN
    v_next_state := 'payment_captured';
    UPDATE private.card_capture_attempts AS capture
       SET capture_state = 'captured', provider_transaction_id = p_provider_transaction_id,
           provider_event_id = p_provider_event_id, evidence_sha256 = p_evidence_sha256,
           completed_at = pg_catalog.now()
     WHERE capture.id = v_capture.id;
    UPDATE private.card_payment_attempts AS attempt
       SET payment_state = 'payment_captured', settlement_state = 'pending',
           financial_resolution_required = false,
           provider_transaction_id = p_provider_transaction_id, captured_at = pg_catalog.now(),
           updated_at = pg_catalog.now()
     WHERE attempt.id = v_attempt.id;
    UPDATE public.storefront_orders SET payment_status = 'paid', updated_at = pg_catalog.now()
     WHERE id = v_attempt.order_id;
  ELSIF p_provider_status = 'ongoing' THEN
    v_next_state := 'capture_ongoing';
    UPDATE private.card_capture_attempts AS capture
       SET capture_state = 'ongoing', provider_transaction_id = p_provider_transaction_id,
           provider_event_id = p_provider_event_id, evidence_sha256 = p_evidence_sha256
     WHERE capture.id = v_capture.id;
    UPDATE private.card_payment_attempts AS attempt
       SET payment_state = 'capture_ongoing', provider_transaction_id = p_provider_transaction_id,
           updated_at = pg_catalog.now()
     WHERE attempt.id = v_attempt.id;
  ELSE
    v_next_state := 'capture_failed';
    UPDATE private.card_capture_attempts AS capture
       SET capture_state = 'failed', provider_transaction_id = p_provider_transaction_id,
           provider_event_id = p_provider_event_id, evidence_sha256 = p_evidence_sha256,
           completed_at = pg_catalog.now()
     WHERE capture.id = v_capture.id;
    UPDATE private.card_payment_attempts AS attempt
       SET payment_state = 'capture_failed', provider_transaction_id = p_provider_transaction_id,
           financial_resolution_required = true, updated_at = pg_catalog.now()
     WHERE attempt.id = v_attempt.id;
    UPDATE public.storefront_orders SET payment_status = 'failed', updated_at = pg_catalog.now()
     WHERE id = v_attempt.order_id;
  END IF;

  INSERT INTO private.card_payment_attempt_events (
    payment_attempt_id, idempotency_key, provider_event_id, event_type,
    previous_state, resulting_state, evidence_sha256, facts
  ) VALUES (
    v_attempt.id, v_event_key, p_provider_event_id,
    CASE p_provider_status WHEN 'captured' THEN 'payment_captured' WHEN 'ongoing' THEN 'capture_ongoing' ELSE 'capture_failed' END,
    v_attempt.payment_state, v_next_state, p_evidence_sha256, v_facts
  );
  IF p_provider_status = 'captured' THEN
    INSERT INTO private.card_payment_attempt_events (
      payment_attempt_id, idempotency_key, event_type, previous_state, resulting_state, facts
    ) VALUES (
      v_attempt.id, 'settlement-pending:' || v_attempt.id::text, 'settlement_pending',
      'payment_captured', 'pending', pg_catalog.jsonb_build_object('capture_attempt_id', v_capture.id)
    );
  END IF;
  RETURN QUERY SELECT v_attempt.id, v_next_state, false;
END;
$function$;
REVOKE ALL ON FUNCTION private.record_card_capture_result(uuid, text, text, text, bigint, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.record_card_capture_result(uuid, text, text, text, bigint, text, text, text) TO service_role;

CREATE OR REPLACE FUNCTION private.record_card_capture_uncertainty(
  p_capture_attempt_id uuid,
  p_transport_outcome text
)
RETURNS TABLE (payment_attempt_id uuid, payment_state text, duplicate boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_capture private.card_capture_attempts%ROWTYPE;
  v_attempt private.card_payment_attempts%ROWTYPE;
  v_order public.storefront_orders%ROWTYPE;
  v_event private.card_payment_attempt_events%ROWTYPE;
  v_event_key text;
  v_facts jsonb;
BEGIN
  SELECT * INTO v_capture FROM private.card_capture_attempts
   WHERE id = p_capture_attempt_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Capture attempt not found.' USING errcode = 'P0002'; END IF;
  SELECT * INTO v_attempt FROM private.card_payment_attempts
   WHERE id = v_capture.payment_attempt_id;
  SELECT * INTO v_order FROM public.storefront_orders
   WHERE id = v_attempt.order_id FOR UPDATE;
  SELECT * INTO v_capture FROM private.card_capture_attempts
   WHERE id = p_capture_attempt_id FOR UPDATE;
  SELECT * INTO v_attempt FROM private.card_payment_attempts
   WHERE id = v_capture.payment_attempt_id FOR UPDATE;
  IF p_transport_outcome IS NULL OR p_transport_outcome NOT IN (
    'timeout', 'connection_reset', 'response_unreadable', 'unknown'
  ) THEN
    RAISE EXCEPTION 'Capture uncertainty requires a recognized transport outcome.' USING errcode = '22023';
  END IF;

  v_event_key := 'capture-uncertain:' || v_capture.id::text;
  v_facts := pg_catalog.jsonb_build_object(
    'capture_attempt_id', v_capture.id,
    'transport_outcome', p_transport_outcome,
    'provider_state', 'unverified'
  );
  SELECT * INTO v_event FROM private.card_payment_attempt_events
   WHERE idempotency_key = v_event_key;
  IF FOUND THEN
    IF v_event.facts IS DISTINCT FROM v_facts THEN
      RAISE EXCEPTION 'Capture uncertainty event conflicts with recorded facts.' USING errcode = '23505';
    END IF;
    RETURN QUERY SELECT v_attempt.id, v_attempt.payment_state, true;
    RETURN;
  END IF;
  IF v_capture.capture_state NOT IN ('requested', 'ongoing', 'uncertain')
     OR v_attempt.payment_state NOT IN ('capture_requested', 'capture_ongoing')
     OR v_order.status <> 'completed'
     OR v_order.payment_method <> 'card' THEN
    RAISE EXCEPTION 'Capture uncertainty is only valid for an unresolved, PIN-completed card capture.' USING errcode = '22023';
  END IF;

  UPDATE private.card_capture_attempts AS capture
     SET capture_state = 'uncertain'
   WHERE capture.id = v_capture.id;
  UPDATE private.card_payment_attempts AS attempt
     SET payment_state = 'capture_ongoing', updated_at = pg_catalog.now()
   WHERE attempt.id = v_attempt.id;
  INSERT INTO private.card_payment_attempt_events (
    payment_attempt_id, idempotency_key, event_type,
    previous_state, resulting_state, facts
  ) VALUES (
    v_attempt.id, v_event_key, 'capture_uncertain',
    v_attempt.payment_state, 'capture_ongoing', v_facts
  );
  RETURN QUERY SELECT v_attempt.id, 'capture_ongoing'::text, false;
END;
$function$;
REVOKE ALL ON FUNCTION private.record_card_capture_uncertainty(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.record_card_capture_uncertainty(uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION private.record_card_settlement_confirmation(
  p_payment_attempt_id uuid,
  p_provider_event_id text,
  p_provider_reference text,
  p_provider_transaction_id text,
  p_capture_amount_cents bigint,
  p_currency text,
  p_platform_gross_share_cents bigint,
  p_business_gross_share_cents bigint,
  p_platform_net_settlement_cents bigint,
  p_business_net_settlement_cents bigint,
  p_reported_processor_fee_cents bigint,
  p_platform_settlement_id text,
  p_platform_settlement_status text,
  p_business_settlement_id text,
  p_business_settlement_status text,
  p_business_subaccount_code text,
  p_evidence_sha256 text
)
RETURNS TABLE (payment_attempt_id uuid, settlement_state text, duplicate boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_attempt private.card_payment_attempts%ROWTYPE;
  v_order public.storefront_orders%ROWTYPE;
  v_owner_id uuid;
  v_publisher_id uuid;
  v_business_name text;
  v_fee_id uuid;
  v_fee_amount numeric(12,2);
  v_order_amount numeric(12,2);
  v_publisher_rate numeric(5,4) := 0.1500;
  v_commission_amount numeric(12,2);
  v_reservation record;
  v_existing_fee private.platform_fee_obligations%ROWTYPE;
  v_existing_commission private.publisher_commissions%ROWTYPE;
  v_existing private.card_payment_settlements%ROWTYPE;
  v_event_key text;
BEGIN
  SELECT * INTO v_attempt FROM private.card_payment_attempts
   WHERE id = p_payment_attempt_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Card payment attempt not found.' USING errcode = 'P0002'; END IF;
  SELECT * INTO v_order FROM public.storefront_orders
   WHERE id = v_attempt.order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Card order not found.' USING errcode = 'P0002'; END IF;
  PERFORM 1 FROM public.businesses AS business_row
   WHERE business_row.id = v_order.business_id FOR UPDATE;
  SELECT * INTO v_attempt FROM private.card_payment_attempts
   WHERE id = p_payment_attempt_id FOR UPDATE;

  IF p_provider_event_id IS NULL OR pg_catalog.btrim(p_provider_event_id) = ''
     OR p_provider_reference IS DISTINCT FROM v_attempt.provider_reference
     OR p_provider_transaction_id IS DISTINCT FROM v_attempt.provider_transaction_id
     OR p_capture_amount_cents IS DISTINCT FROM v_attempt.payment_amount_cents
     OR v_attempt.order_subtotal_cents IS DISTINCT FROM pg_catalog.round(v_order.subtotal * 100)::bigint
     OR v_attempt.order_subtotal_cents + v_attempt.customer_price_adjustment_cents <> p_capture_amount_cents
     OR p_currency IS DISTINCT FROM v_attempt.currency
     OR p_platform_gross_share_cents IS DISTINCT FROM v_attempt.expected_platform_share_cents
     OR p_business_gross_share_cents IS DISTINCT FROM v_attempt.expected_business_share_cents
     OR p_platform_gross_share_cents + p_business_gross_share_cents <> p_capture_amount_cents
     OR p_platform_net_settlement_cents IS NULL OR p_platform_net_settlement_cents < 0
     OR p_business_net_settlement_cents IS NULL OR p_business_net_settlement_cents < 0
     OR p_platform_net_settlement_cents + p_business_net_settlement_cents > p_capture_amount_cents
     OR p_reported_processor_fee_cents IS NULL OR p_reported_processor_fee_cents < 0
     OR p_platform_settlement_id IS NULL OR pg_catalog.btrim(p_platform_settlement_id) = ''
     OR p_business_settlement_id IS NULL OR pg_catalog.btrim(p_business_settlement_id) = ''
     OR p_platform_settlement_id = p_business_settlement_id
     OR p_platform_settlement_status IS DISTINCT FROM 'success'
     OR p_business_settlement_status IS DISTINCT FROM 'success'
     OR p_platform_net_settlement_cents + p_reported_processor_fee_cents <> p_platform_gross_share_cents
     OR p_business_net_settlement_cents <> p_business_gross_share_cents
     OR p_business_subaccount_code IS DISTINCT FROM v_attempt.business_subaccount_code
     OR p_evidence_sha256 IS NULL OR p_evidence_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Paystack settlement evidence does not match the captured order allocation.' USING errcode = '22023';
  END IF;

  SELECT settlement.* INTO v_existing
  FROM private.card_payment_settlements AS settlement
  WHERE settlement.payment_attempt_id = v_attempt.id;
  IF FOUND THEN
    IF v_existing.provider_event_id IS DISTINCT FROM p_provider_event_id
       OR v_existing.provider_reference IS DISTINCT FROM p_provider_reference
       OR v_existing.provider_transaction_id IS DISTINCT FROM p_provider_transaction_id
       OR v_existing.capture_amount_cents IS DISTINCT FROM p_capture_amount_cents
       OR v_existing.currency IS DISTINCT FROM p_currency
       OR v_existing.platform_gross_share_cents IS DISTINCT FROM p_platform_gross_share_cents
       OR v_existing.business_gross_share_cents IS DISTINCT FROM p_business_gross_share_cents
       OR v_existing.platform_net_settlement_cents IS DISTINCT FROM p_platform_net_settlement_cents
       OR v_existing.business_net_settlement_cents IS DISTINCT FROM p_business_net_settlement_cents
       OR v_existing.reported_processor_fee_cents IS DISTINCT FROM p_reported_processor_fee_cents
       OR v_existing.platform_settlement_id IS DISTINCT FROM p_platform_settlement_id
       OR v_existing.platform_settlement_status IS DISTINCT FROM p_platform_settlement_status
       OR v_existing.business_settlement_id IS DISTINCT FROM p_business_settlement_id
       OR v_existing.business_settlement_status IS DISTINCT FROM p_business_settlement_status
       OR v_existing.business_subaccount_code IS DISTINCT FROM p_business_subaccount_code
       OR v_existing.evidence_sha256 IS DISTINCT FROM p_evidence_sha256 THEN
      RAISE EXCEPTION 'A conflicting settlement is already recorded for this card attempt.' USING errcode = '23505';
    END IF;
    RETURN QUERY SELECT v_attempt.id, 'confirmed'::text, true;
    RETURN;
  END IF;
  IF v_attempt.payment_state <> 'payment_captured'
     OR v_attempt.settlement_state NOT IN ('pending', 'failed')
     OR v_order.status <> 'completed'
     OR v_order.payment_status <> 'paid' THEN
    RAISE EXCEPTION 'Settlement cannot be recognized before verified capture and completed exchange.' USING errcode = '22023';
  END IF;

  SELECT business_row.owner_id, business_row.name, owner_profile.referred_by_publisher_id
    INTO v_owner_id, v_business_name, v_publisher_id
  FROM public.businesses AS business_row
  LEFT JOIN public.business_owner_profiles AS owner_profile ON owner_profile.user_id = business_row.owner_id
  WHERE business_row.id = v_order.business_id;
  v_order_amount := pg_catalog.round(v_order.subtotal, 2);
  v_fee_amount := pg_catalog.round(v_order_amount * 0.0500, 2);
  v_business_name := COALESCE(NULLIF(pg_catalog.btrim(v_business_name), ''), 'StoreNest business');

  INSERT INTO private.platform_fee_obligations (
    source_order_id, source_test_transaction_id, business_owner_user_id, business_id,
    publisher_id, business_name_snapshot, order_amount, platform_fee_rate,
    platform_fee_amount, amount_collected, fee_status, is_test
  ) VALUES (
    v_order.id, NULL, v_owner_id, v_order.business_id, v_publisher_id, v_business_name,
    v_order_amount, 0.0500, v_fee_amount, 0, 'outstanding', false
  ) ON CONFLICT (source_order_id) DO NOTHING;
  SELECT fee.* INTO v_existing_fee
  FROM private.platform_fee_obligations AS fee
  WHERE fee.source_order_id = v_order.id
  FOR UPDATE;
  IF NOT FOUND
     OR v_existing_fee.business_owner_user_id IS DISTINCT FROM v_owner_id
     OR v_existing_fee.business_id IS DISTINCT FROM v_order.business_id
     OR v_existing_fee.publisher_id IS DISTINCT FROM v_publisher_id
     OR v_existing_fee.business_name_snapshot IS DISTINCT FROM v_business_name
     OR v_existing_fee.order_amount IS DISTINCT FROM v_order_amount
     OR v_existing_fee.platform_fee_rate IS DISTINCT FROM 0.0500::numeric
     OR v_existing_fee.platform_fee_amount IS DISTINCT FROM pg_catalog.round(v_order_amount * 0.0500, 2)
     OR v_existing_fee.amount_collected <> 0
     OR v_existing_fee.fee_status <> 'outstanding'
     OR v_existing_fee.is_test IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Existing card fee ledger entry requires controlled reconciliation before settlement.' USING errcode = '23514';
  END IF;
  v_fee_id := v_existing_fee.id;
  v_fee_amount := v_existing_fee.platform_fee_amount;

  v_event_key := 'paystack:' || v_attempt.id::text || ':' || p_provider_event_id || ':settlement';
  INSERT INTO private.card_payment_settlements (
    payment_attempt_id, current_fee_obligation_id, provider_event_id,
    provider_reference, provider_transaction_id, capture_amount_cents, currency,
    platform_gross_share_cents, business_gross_share_cents,
    platform_net_settlement_cents, business_net_settlement_cents,
    reported_processor_fee_cents, unallocated_settlement_difference_cents,
    platform_settlement_id, platform_settlement_status,
    business_settlement_id, business_settlement_status, business_subaccount_code,
    evidence_sha256
  ) VALUES (
    v_attempt.id, v_fee_id, p_provider_event_id, p_provider_reference,
    p_provider_transaction_id, p_capture_amount_cents, p_currency,
    p_platform_gross_share_cents, p_business_gross_share_cents,
    p_platform_net_settlement_cents, p_business_net_settlement_cents,
    p_reported_processor_fee_cents,
    p_capture_amount_cents - p_platform_net_settlement_cents - p_business_net_settlement_cents,
    p_platform_settlement_id, p_platform_settlement_status,
    p_business_settlement_id, p_business_settlement_status, p_business_subaccount_code,
    p_evidence_sha256
  );
  UPDATE private.card_payment_attempts AS attempt
     SET settlement_state = 'confirmed', current_fee_obligation_id = v_fee_id,
         financial_resolution_required = false,
         updated_at = pg_catalog.now()
   WHERE attempt.id = v_attempt.id;
  UPDATE private.platform_fee_obligations AS fee
     SET amount_collected = fee.platform_fee_amount,
         fee_status = 'collected'
   WHERE fee.id = v_fee_id;
  INSERT INTO private.platform_fee_ledger_events (
    event_key, platform_fee_obligation_id, payment_attempt_id, event_type,
    amount_cents, evidence_sha256, facts
  ) VALUES (
    'card-current-fee:' || v_attempt.id::text, v_fee_id, v_attempt.id,
    'fee_collection_confirmed', pg_catalog.round(v_fee_amount * 100)::bigint,
    p_evidence_sha256, pg_catalog.jsonb_build_object('settlement_event_id', p_provider_event_id)
  );

  FOR v_reservation IN
    SELECT reservation.id, reservation.platform_fee_obligation_id, reservation.amount_cents,
           reservation.reservation_state
    FROM private.fee_recovery_reservations AS reservation
    WHERE reservation.payment_attempt_id = v_attempt.id
    ORDER BY reservation.platform_fee_obligation_id
    FOR UPDATE
  LOOP
    IF v_reservation.reservation_state <> 'reserved' THEN
      RAISE EXCEPTION 'Outstanding fee reservation is no longer active.' USING errcode = '23514';
    END IF;
    UPDATE private.platform_fee_obligations AS fee
       SET amount_collected = fee.amount_collected + (v_reservation.amount_cents::numeric / 100),
           fee_status = CASE
             WHEN fee.amount_collected + (v_reservation.amount_cents::numeric / 100) = fee.platform_fee_amount THEN 'collected'
             ELSE 'outstanding'
           END
     WHERE fee.id = v_reservation.platform_fee_obligation_id
       AND fee.fee_status = 'outstanding'
       AND fee.amount_collected + (v_reservation.amount_cents::numeric / 100) <= fee.platform_fee_amount;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Outstanding fee reservation exceeds the unrecovered obligation.' USING errcode = '23514';
    END IF;
    UPDATE private.fee_recovery_reservations AS reservation
       SET reservation_state = 'collected', resolved_at = pg_catalog.now(),
           settlement_id = (SELECT settlement.id FROM private.card_payment_settlements AS settlement WHERE settlement.payment_attempt_id = v_attempt.id)
     WHERE reservation.id = v_reservation.id;
    INSERT INTO private.platform_fee_ledger_events (
      event_key, platform_fee_obligation_id, payment_attempt_id, event_type,
      amount_cents, evidence_sha256, facts
    ) VALUES (
      'fee-recovery-collected:' || v_reservation.id::text,
      v_reservation.platform_fee_obligation_id, v_attempt.id, 'fee_collection_confirmed',
      v_reservation.amount_cents, p_evidence_sha256,
      pg_catalog.jsonb_build_object('settlement_event_id', p_provider_event_id, 'reservation_id', v_reservation.id)
    );
    UPDATE private.publisher_commissions AS commission
       SET status = 'earned', earned_at = pg_catalog.now()
     WHERE commission.platform_fee_obligation_id = v_reservation.platform_fee_obligation_id
       AND commission.status = 'pending'
       AND EXISTS (
         SELECT 1 FROM private.platform_fee_obligations AS fee
         WHERE fee.id = commission.platform_fee_obligation_id
           AND fee.fee_status = 'collected'
           AND fee.amount_collected = fee.platform_fee_amount
       );
  END LOOP;

  IF v_publisher_id IS NOT NULL THEN
    v_commission_amount := pg_catalog.round(v_fee_amount * v_publisher_rate, 2);
    INSERT INTO private.publisher_commissions (
      platform_fee_obligation_id, source_order_id, source_test_transaction_id,
      publisher_id, business_owner_user_id, business_id, business_name_snapshot,
      payment_method, commission_rate, commission_amount, status, is_test, earned_at
    ) VALUES (
      v_fee_id, v_order.id, NULL, v_publisher_id, v_owner_id, v_order.business_id,
      v_business_name, 'card', v_publisher_rate, v_commission_amount,
      'earned', false, pg_catalog.now()
    ) ON CONFLICT DO NOTHING;
    SELECT commission.* INTO v_existing_commission
    FROM private.publisher_commissions AS commission
    WHERE commission.platform_fee_obligation_id = v_fee_id
    FOR UPDATE;
    IF NOT FOUND
       OR v_existing_commission.source_order_id IS DISTINCT FROM v_order.id
       OR v_existing_commission.source_test_transaction_id IS NOT NULL
       OR v_existing_commission.publisher_id IS DISTINCT FROM v_publisher_id
       OR v_existing_commission.business_owner_user_id IS DISTINCT FROM v_owner_id
       OR v_existing_commission.business_id IS DISTINCT FROM v_order.business_id
       OR v_existing_commission.payment_method IS DISTINCT FROM 'card'
       OR v_existing_commission.commission_rate IS DISTINCT FROM v_publisher_rate
       OR v_existing_commission.commission_amount IS DISTINCT FROM v_commission_amount
       OR v_existing_commission.is_test IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Existing publisher compensation differs from the verified card fee; controlled reconciliation is required.'
        USING errcode = '23514';
    END IF;
    IF v_existing_commission.status = 'pending' THEN
      UPDATE private.publisher_commissions AS commission
         SET status = 'earned', earned_at = pg_catalog.now()
       WHERE commission.id = v_existing_commission.id;
    END IF;
  END IF;

  INSERT INTO private.card_payment_attempt_events (
    payment_attempt_id, idempotency_key, provider_event_id, event_type,
    previous_state, resulting_state, evidence_sha256, facts
  ) VALUES (
    v_attempt.id, v_event_key, p_provider_event_id, 'settlement_confirmed',
    'pending', 'confirmed', p_evidence_sha256,
    pg_catalog.jsonb_build_object(
      'capture_amount_cents', p_capture_amount_cents,
      'platform_gross_share_cents', p_platform_gross_share_cents,
      'business_gross_share_cents', p_business_gross_share_cents,
      'reported_processor_fee_cents', p_reported_processor_fee_cents,
      'cost_allocation_status', 'unresolved'
    )
  );
  RETURN QUERY SELECT v_attempt.id, 'confirmed'::text, false;
END;
$function$;
REVOKE ALL ON FUNCTION private.record_card_settlement_confirmation(uuid, text, text, text, bigint, text, bigint, bigint, bigint, bigint, bigint, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.record_card_settlement_confirmation(uuid, text, text, text, bigint, text, bigint, bigint, bigint, bigint, bigint, text, text, text, text, text, text) TO service_role;

CREATE OR REPLACE FUNCTION private.record_card_settlement_failure(
  p_payment_attempt_id uuid,
  p_provider_event_id text,
  p_provider_reference text,
  p_provider_transaction_id text,
  p_failure_scope text,
  p_amount_cents bigint,
  p_currency text,
  p_evidence_sha256 text
)
RETURNS TABLE (payment_attempt_id uuid, settlement_state text, duplicate boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_attempt private.card_payment_attempts%ROWTYPE;
  v_order public.storefront_orders%ROWTYPE;
  v_event private.card_payment_attempt_events%ROWTYPE;
  v_event_key text;
  v_facts jsonb;
BEGIN
  SELECT * INTO v_attempt FROM private.card_payment_attempts
   WHERE id = p_payment_attempt_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Card payment attempt not found.' USING errcode = 'P0002'; END IF;
  SELECT * INTO v_order FROM public.storefront_orders
   WHERE id = v_attempt.order_id FOR UPDATE;
  SELECT * INTO v_attempt FROM private.card_payment_attempts
   WHERE id = p_payment_attempt_id FOR UPDATE;
  IF p_provider_event_id IS NULL OR pg_catalog.btrim(p_provider_event_id) = ''
     OR p_provider_reference IS DISTINCT FROM v_attempt.provider_reference
     OR p_provider_transaction_id IS DISTINCT FROM v_attempt.provider_transaction_id
     OR p_failure_scope IS NULL OR p_failure_scope NOT IN ('platform', 'business', 'both')
     OR p_amount_cents IS DISTINCT FROM v_attempt.payment_amount_cents
     OR p_currency IS DISTINCT FROM v_attempt.currency
     OR p_evidence_sha256 IS NULL OR p_evidence_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Paystack settlement failure evidence does not match the captured order.' USING errcode = '22023';
  END IF;
  v_event_key := 'paystack:' || v_attempt.id::text || ':' || p_provider_event_id || ':settlement-failed';
  v_facts := pg_catalog.jsonb_build_object(
    'reference', p_provider_reference,
    'transaction_id', p_provider_transaction_id,
    'failure_scope', p_failure_scope,
    'amount_cents', p_amount_cents,
    'currency', p_currency
  );
  SELECT * INTO v_event FROM private.card_payment_attempt_events
   WHERE idempotency_key = v_event_key;
  IF FOUND THEN
    IF v_event.evidence_sha256 IS DISTINCT FROM p_evidence_sha256 OR v_event.facts IS DISTINCT FROM v_facts THEN
      RAISE EXCEPTION 'Duplicate settlement failure event conflicts with the recorded evidence.' USING errcode = '23505';
    END IF;
    RETURN QUERY SELECT v_attempt.id, v_attempt.settlement_state, true;
    RETURN;
  END IF;
  IF v_attempt.payment_state <> 'payment_captured'
     OR v_attempt.settlement_state NOT IN ('pending', 'failed')
     OR v_order.status <> 'completed'
     OR v_order.payment_status <> 'paid'
     OR EXISTS (
       SELECT 1 FROM private.card_payment_settlements AS settlement
       WHERE settlement.payment_attempt_id = v_attempt.id
     ) THEN
    RAISE EXCEPTION 'Settlement failure cannot be recorded before capture or after a confirmed settlement.' USING errcode = '22023';
  END IF;
  UPDATE private.card_payment_attempts AS attempt
     SET settlement_state = 'failed', financial_resolution_required = true,
         updated_at = pg_catalog.now()
   WHERE attempt.id = v_attempt.id;
  INSERT INTO private.card_payment_attempt_events (
    payment_attempt_id, idempotency_key, provider_event_id, event_type,
    previous_state, resulting_state, evidence_sha256, facts
  ) VALUES (
    v_attempt.id, v_event_key, p_provider_event_id, 'settlement_failed',
    v_attempt.settlement_state, 'failed', p_evidence_sha256, v_facts
  );
  RETURN QUERY SELECT v_attempt.id, 'failed'::text, false;
END;
$function$;
REVOKE ALL ON FUNCTION private.record_card_settlement_failure(uuid, text, text, text, text, bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.record_card_settlement_failure(uuid, text, text, text, text, bigint, text, text) TO service_role;

CREATE OR REPLACE FUNCTION private.record_card_authorization_release(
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
  v_order public.storefront_orders%ROWTYPE;
  v_event private.card_payment_attempt_events%ROWTYPE;
  v_event_key text;
  v_facts jsonb;
BEGIN
  SELECT * INTO v_attempt FROM private.card_payment_attempts
   WHERE id = p_payment_attempt_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Card payment attempt not found.' USING errcode = 'P0002'; END IF;
  SELECT * INTO v_order FROM public.storefront_orders WHERE id = v_attempt.order_id FOR UPDATE;
  SELECT * INTO v_attempt FROM private.card_payment_attempts
   WHERE id = p_payment_attempt_id FOR UPDATE;
  IF p_provider_event_id IS NULL OR pg_catalog.btrim(p_provider_event_id) = ''
     OR p_provider_reference IS DISTINCT FROM v_attempt.provider_reference
     OR p_amount_cents IS DISTINCT FROM v_attempt.payment_amount_cents
     OR p_currency IS DISTINCT FROM v_attempt.currency
     OR p_evidence_sha256 IS NULL OR p_evidence_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Provider release evidence does not match the authorization.' USING errcode = '22023';
  END IF;
  v_event_key := 'paystack:' || v_attempt.id::text || ':' || p_provider_event_id || ':release';
  v_facts := pg_catalog.jsonb_build_object('reference', p_provider_reference, 'amount_cents', p_amount_cents, 'currency', p_currency);
  SELECT * INTO v_event FROM private.card_payment_attempt_events WHERE idempotency_key = v_event_key;
  IF FOUND THEN
    IF v_event.evidence_sha256 IS DISTINCT FROM p_evidence_sha256 OR v_event.facts IS DISTINCT FROM v_facts THEN
      RAISE EXCEPTION 'Duplicate release event conflicts with the recorded evidence.' USING errcode = '23505';
    END IF;
    RETURN QUERY SELECT v_attempt.id, v_attempt.payment_state, true;
    RETURN;
  END IF;
  IF v_attempt.payment_state NOT IN ('funds_reserved', 'expired', 'payment_failed', 'capture_failed', 'abandoned')
     OR (v_attempt.payment_state = 'funds_reserved' AND v_order.status <> 'cancelled')
     OR (v_order.status = 'completed')
     OR v_attempt.settlement_state IN ('confirmed', 'reversed') THEN
    RAISE EXCEPTION 'This authorization cannot be released through the unresolved-payment path.' USING errcode = '22023';
  END IF;

  UPDATE private.fee_recovery_reservations AS reservation
     SET reservation_state = 'released', resolved_at = pg_catalog.now()
   WHERE reservation.payment_attempt_id = v_attempt.id
     AND reservation.reservation_state = 'reserved';
  INSERT INTO private.platform_fee_ledger_events (
    event_key, platform_fee_obligation_id, payment_attempt_id, event_type,
    amount_cents, evidence_sha256, facts
  )
  SELECT 'fee-recovery-released:' || reservation.id::text,
         reservation.platform_fee_obligation_id, v_attempt.id, 'recovery_released',
         reservation.amount_cents, p_evidence_sha256,
         pg_catalog.jsonb_build_object('provider_event_id', p_provider_event_id)
  FROM private.fee_recovery_reservations AS reservation
  WHERE reservation.payment_attempt_id = v_attempt.id
    AND reservation.reservation_state = 'released'
  ON CONFLICT (event_key) DO NOTHING;
  UPDATE private.card_payment_attempts AS attempt
     SET payment_state = 'authorization_released', authorization_released_at = pg_catalog.now(),
         updated_at = pg_catalog.now()
   WHERE attempt.id = v_attempt.id;
  INSERT INTO private.card_payment_attempt_events (
    payment_attempt_id, idempotency_key, provider_event_id, event_type,
    previous_state, resulting_state, evidence_sha256, facts
  ) VALUES (
    v_attempt.id, v_event_key, p_provider_event_id, 'authorization_released',
    v_attempt.payment_state, 'authorization_released', p_evidence_sha256,
    v_facts
  );
  IF v_order.payment_status IN ('unpaid', 'pending') THEN
    UPDATE public.storefront_orders SET payment_status = 'failed', updated_at = pg_catalog.now()
     WHERE id = v_order.id;
  END IF;
  RETURN QUERY SELECT v_attempt.id, 'authorization_released'::text, false;
END;
$function$;
REVOKE ALL ON FUNCTION private.record_card_authorization_release(uuid, text, text, bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.record_card_authorization_release(uuid, text, text, bigint, text, text) TO service_role;

CREATE OR REPLACE FUNCTION private.record_card_payment_resolution(
  p_payment_attempt_id uuid,
  p_provider_event_id text,
  p_provider_reference text,
  p_resolution text,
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
  v_order public.storefront_orders%ROWTYPE;
  v_event private.card_payment_attempt_events%ROWTYPE;
  v_event_key text;
  v_facts jsonb;
BEGIN
  SELECT * INTO v_attempt FROM private.card_payment_attempts
   WHERE id = p_payment_attempt_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Card payment attempt not found.' USING errcode = 'P0002'; END IF;
  SELECT * INTO v_order FROM public.storefront_orders WHERE id = v_attempt.order_id FOR UPDATE;
  SELECT * INTO v_attempt FROM private.card_payment_attempts
   WHERE id = p_payment_attempt_id FOR UPDATE;
  IF p_provider_event_id IS NULL OR pg_catalog.btrim(p_provider_event_id) = ''
     OR p_provider_reference IS DISTINCT FROM v_attempt.provider_reference
     OR p_resolution IS NULL OR p_resolution NOT IN ('payment_failed', 'abandoned', 'expired', 'refund_pending', 'refunded', 'disputed', 'chargeback')
     OR p_amount_cents IS NULL OR p_amount_cents <= 0 OR p_amount_cents > v_attempt.payment_amount_cents
     OR p_currency IS DISTINCT FROM v_attempt.currency
     OR p_evidence_sha256 IS NULL OR p_evidence_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Provider resolution evidence is invalid or does not match the payment.' USING errcode = '22023';
  END IF;
  v_event_key := 'paystack:' || v_attempt.id::text || ':' || p_provider_event_id || ':' || p_resolution;
  v_facts := pg_catalog.jsonb_build_object('reference', p_provider_reference, 'amount_cents', p_amount_cents, 'currency', p_currency);
  SELECT * INTO v_event FROM private.card_payment_attempt_events WHERE idempotency_key = v_event_key;
  IF FOUND THEN
    IF v_event.evidence_sha256 IS DISTINCT FROM p_evidence_sha256 OR v_event.facts IS DISTINCT FROM v_facts THEN
      RAISE EXCEPTION 'Duplicate resolution event conflicts with the recorded evidence.' USING errcode = '23505';
    END IF;
    RETURN QUERY SELECT v_attempt.id, v_attempt.payment_state, true;
    RETURN;
  END IF;
  IF p_resolution IN ('refund_pending', 'refunded', 'chargeback')
     AND v_attempt.payment_state NOT IN ('payment_captured', 'refund_pending', 'disputed', 'chargeback') THEN
    RAISE EXCEPTION 'A refund or chargeback event requires a verified capture.' USING errcode = '22023';
  END IF;
  IF p_resolution IN ('payment_failed', 'abandoned')
     AND v_attempt.payment_state NOT IN ('awaiting_authorization', 'authorized', 'funds_reserved', 'capture_failed') THEN
    RAISE EXCEPTION 'This payment cannot enter a pre-capture failure state.' USING errcode = '22023';
  END IF;
  IF p_resolution = 'expired' AND v_attempt.payment_state NOT IN ('awaiting_authorization', 'authorized', 'funds_reserved') THEN
    RAISE EXCEPTION 'Only an uncollected authorization can expire.' USING errcode = '22023';
  END IF;
  IF p_resolution = 'refunded' AND p_amount_cents <> v_attempt.payment_amount_cents THEN
    RAISE EXCEPTION 'A partial refund cannot be recorded as a full refunded payment.' USING errcode = '22023';
  END IF;

  IF p_resolution IN ('payment_failed', 'abandoned', 'expired')
     AND v_attempt.funds_reserved_at IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM private.card_capture_attempts AS capture
       WHERE capture.payment_attempt_id = v_attempt.id
     ) THEN
    UPDATE private.fee_recovery_reservations AS reservation
       SET reservation_state = 'released', resolved_at = pg_catalog.now()
     WHERE reservation.payment_attempt_id = v_attempt.id
       AND reservation.reservation_state = 'reserved';
    INSERT INTO private.platform_fee_ledger_events (
      event_key, platform_fee_obligation_id, payment_attempt_id, event_type,
      amount_cents, evidence_sha256, facts
    )
    SELECT 'fee-recovery-released:' || reservation.id::text,
           reservation.platform_fee_obligation_id, v_attempt.id, 'recovery_released',
           reservation.amount_cents, p_evidence_sha256,
           pg_catalog.jsonb_build_object('provider_event_id', p_provider_event_id, 'payment_resolution', p_resolution)
    FROM private.fee_recovery_reservations AS reservation
    WHERE reservation.payment_attempt_id = v_attempt.id
      AND reservation.reservation_state = 'released'
    ON CONFLICT (event_key) DO NOTHING;
  END IF;

  UPDATE private.card_payment_attempts AS attempt
     SET payment_state = p_resolution,
         settlement_state = CASE
           WHEN p_resolution = 'disputed' THEN 'disputed'
           WHEN p_resolution IN ('refunded', 'chargeback') THEN 'reversed'
           ELSE attempt.settlement_state
         END,
         financial_resolution_required = p_resolution IN ('refund_pending', 'refunded', 'disputed', 'chargeback'),
         updated_at = pg_catalog.now()
   WHERE attempt.id = v_attempt.id;
  INSERT INTO private.card_payment_attempt_events (
    payment_attempt_id, idempotency_key, provider_event_id, event_type,
    previous_state, resulting_state, evidence_sha256, facts
  ) VALUES (
    v_attempt.id, v_event_key, p_provider_event_id, p_resolution,
    v_attempt.payment_state, p_resolution, p_evidence_sha256, v_facts
  );
  IF p_resolution = 'payment_failed' THEN
    UPDATE public.storefront_orders SET payment_status = 'failed', updated_at = pg_catalog.now()
     WHERE id = v_attempt.order_id AND payment_status IN ('unpaid', 'pending');
  ELSIF p_resolution = 'refunded' THEN
    UPDATE public.storefront_orders SET payment_status = 'refunded', updated_at = pg_catalog.now()
     WHERE id = v_attempt.order_id AND payment_status = 'paid';
  END IF;
  RETURN QUERY SELECT v_attempt.id, p_resolution, false;
END;
$function$;
REVOKE ALL ON FUNCTION private.record_card_payment_resolution(uuid, text, text, text, bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.record_card_payment_resolution(uuid, text, text, text, bigint, text, text) TO service_role;

COMMENT ON TABLE private.card_payment_attempts IS
  'Server-only Paystack preauthorization, exchange, capture and settlement state. Payment processing cost allocation remains unresolved.';
COMMENT ON TABLE private.card_payment_settlements IS
  'Append-only verified settlement evidence; gross split is reconciled separately from still-unresolved processor-cost allocation.';
COMMENT ON TABLE private.fee_recovery_reservations IS
  'Atomic reservations against old outstanding StoreNest fees. Reservations become collected only inside verified settlement reconciliation.';
COMMENT ON FUNCTION private.record_storefront_order_publisher_commission(uuid) IS
  'Pay on Collection only: records the 5% StoreNest obligation for every eligible business and creates publisher compensation only when referral attribution exists.';
