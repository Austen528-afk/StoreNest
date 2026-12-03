-- Historical attempts keep their approved amounts. The creation RPC requires zero for new attempts.
ALTER TABLE private.card_payment_attempts
  DROP CONSTRAINT card_payment_attempts_customer_price_adjustment_cents_check,
  ADD CONSTRAINT card_payment_attempts_customer_price_adjustment_cents_check
    CHECK (customer_price_adjustment_cents >= 0);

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
  IF p_customer_price_adjustment_cents IS DISTINCT FROM 0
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
