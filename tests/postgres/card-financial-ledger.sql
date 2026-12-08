-- Functional checks run only against the synthetic Postgres baseline.
INSERT INTO auth.users (id) VALUES
  ('00000000-0000-0000-0000-000000000101'),
  ('00000000-0000-0000-0000-000000000102'),
  ('00000000-0000-0000-0000-000000000201');
INSERT INTO public.publisher_profiles (id, user_id, display_name)
VALUES ('00000000-0000-0000-0000-000000000201', '00000000-0000-0000-0000-000000000201', 'Synthetic Publisher');
INSERT INTO public.business_owner_profiles (user_id, full_name, referred_by_publisher_id) VALUES
  ('00000000-0000-0000-0000-000000000101', 'Non referred owner', NULL),
  ('00000000-0000-0000-0000-000000000102', 'Referred owner', '00000000-0000-0000-0000-000000000201');
INSERT INTO public.businesses (id, owner_id, name) VALUES
  ('00000000-0000-0000-0000-000000000301', '00000000-0000-0000-0000-000000000101', 'Cash Store'),
  ('00000000-0000-0000-0000-000000000302', '00000000-0000-0000-0000-000000000102', 'Referred Store');
INSERT INTO public.storefront_orders (
  id, business_id, customer_name, contact_phone, payment_method, payment_status, status, items, subtotal
) VALUES
  ('00000000-0000-0000-0000-000000000401', '00000000-0000-0000-0000-000000000301', 'Customer A', '+27000000001', 'pay_on_collection', 'unpaid', 'ready', '[]', 100.00),
  ('00000000-0000-0000-0000-000000000402', '00000000-0000-0000-0000-000000000302', 'Customer B', '+27000000002', 'pay_on_collection', 'unpaid', 'ready', '[]', 100.00);
UPDATE storenest_private.storefront_order_collection_pins SET pin_value = '111111'
 WHERE order_id = '00000000-0000-0000-0000-000000000401';
UPDATE storenest_private.storefront_order_collection_pins SET pin_value = '222222'
 WHERE order_id = '00000000-0000-0000-0000-000000000402';

DO $test$
DECLARE
  v_result record;
  v_attempt record;
  v_capture record;
  v_settlement record;
  v_fee_count integer;
  v_fee_id uuid;
BEGIN
  -- Incorrect PIN must not complete the exchange or trigger a cash fee.
  PERFORM pg_catalog.set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000101', true);
  SELECT * INTO v_result FROM storenest_private.verify_storefront_order_collection_pin(
    '00000000-0000-0000-0000-000000000401', '999999'
  );
  IF v_result.verified OR v_result.status <> 'ready'
     OR EXISTS (SELECT 1 FROM private.platform_fee_obligations WHERE source_order_id = '00000000-0000-0000-0000-000000000401') THEN
    RAISE EXCEPTION 'Incorrect collection PIN caused an exchange or financial event.';
  END IF;
  SELECT * INTO v_result FROM storenest_private.verify_storefront_order_collection_pin(
    '00000000-0000-0000-0000-000000000401', '111111'
  );
  IF NOT v_result.verified OR v_result.status <> 'completed' THEN RAISE EXCEPTION 'Correct PIN did not complete the exchange.'; END IF;
  BEGIN
    SELECT * INTO v_result FROM storenest_private.verify_storefront_order_collection_pin(
      '00000000-0000-0000-0000-000000000401', '111111'
    );
    RAISE EXCEPTION 'Consumed PIN was accepted twice.';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  SELECT * INTO v_result FROM storenest_private.confirm_storefront_order_cash_payment(
    '00000000-0000-0000-0000-000000000401'
  );
  IF NOT v_result.confirmed OR v_result.payment_status <> 'paid' THEN RAISE EXCEPTION 'Cash confirmation failed.'; END IF;
  PERFORM * FROM storenest_private.confirm_storefront_order_cash_payment(
    '00000000-0000-0000-0000-000000000401'
  );
  SELECT count(*) INTO v_fee_count FROM private.platform_fee_obligations
   WHERE source_order_id = '00000000-0000-0000-0000-000000000401';
  IF v_fee_count <> 1 THEN RAISE EXCEPTION 'Non-referred cash order did not create exactly one fee obligation.'; END IF;
  IF (SELECT platform_fee_amount FROM private.platform_fee_obligations WHERE source_order_id = '00000000-0000-0000-0000-000000000401') <> 5.00
     OR (SELECT amount_collected FROM private.platform_fee_obligations WHERE source_order_id = '00000000-0000-0000-0000-000000000401') <> 0
     OR (SELECT fee_status FROM private.platform_fee_obligations WHERE source_order_id = '00000000-0000-0000-0000-000000000401') <> 'outstanding' THEN
    RAISE EXCEPTION 'Non-referred Pay on Collection fee is not an outstanding R5 obligation.';
  END IF;
  IF EXISTS (SELECT 1 FROM private.publisher_commissions WHERE source_order_id = '00000000-0000-0000-0000-000000000401') THEN
    RAISE EXCEPTION 'Non-referred business received a publisher commission.';
  END IF;
  BEGIN
    UPDATE public.storefront_orders SET payment_method = 'card'
     WHERE id = '00000000-0000-0000-0000-000000000401';
    RAISE EXCEPTION 'A ready Pay on Collection order switched to card without reserved funds.';
  EXCEPTION WHEN SQLSTATE '23514' THEN NULL;
  END;
  IF (SELECT payment_method FROM public.storefront_orders WHERE id = '00000000-0000-0000-0000-000000000401') <> 'pay_on_collection' THEN
    RAISE EXCEPTION 'Card preparation gate allowed a cash order to change its payment method.';
  END IF;

  -- The same unchanged PIN/cash path still records referred-owner fees and leaves publisher pay pending.
  PERFORM pg_catalog.set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000102', true);
  SELECT * INTO v_result FROM storenest_private.verify_storefront_order_collection_pin(
    '00000000-0000-0000-0000-000000000402', '222222'
  );
  IF NOT v_result.verified THEN RAISE EXCEPTION 'Referred order PIN verification failed.'; END IF;
  SELECT * INTO v_result FROM storenest_private.confirm_storefront_order_cash_payment(
    '00000000-0000-0000-0000-000000000402'
  );
  IF NOT v_result.confirmed THEN RAISE EXCEPTION 'Referred cash confirmation failed.'; END IF;
  SELECT fee.id INTO v_fee_id FROM private.platform_fee_obligations fee
   WHERE fee.source_order_id = '00000000-0000-0000-0000-000000000402';
  IF NOT EXISTS (SELECT 1 FROM private.publisher_commissions
    WHERE platform_fee_obligation_id = v_fee_id AND status = 'pending' AND commission_amount = 0.75) THEN
    RAISE EXCEPTION 'Referred cash publisher commission is not pending at the existing 15%% rate.';
  END IF;

  -- A missing mapping is rejected before a R200 card allocation is created.
  INSERT INTO public.storefront_orders (
    id, business_id, customer_name, contact_phone, payment_method, payment_status, status, items, subtotal
  ) VALUES (
    '00000000-0000-0000-0000-000000000403', '00000000-0000-0000-0000-000000000302',
    'Card Customer', '+27000000003', 'card', 'pending', 'new', '[]', 200.00
  );
  UPDATE storenest_private.storefront_order_collection_pins SET pin_value = '333333'
   WHERE order_id = '00000000-0000-0000-0000-000000000403';

  -- The business cannot accept or prepare a card order until funds are secured.
  BEGIN
    UPDATE public.storefront_orders SET status = 'ready'
     WHERE id = '00000000-0000-0000-0000-000000000403';
    RAISE EXCEPTION 'Card order became ready without a verified reservation.';
  EXCEPTION WHEN SQLSTATE '23514' THEN NULL;
  END;
  IF (SELECT status FROM public.storefront_orders WHERE id = '00000000-0000-0000-0000-000000000403') <> 'new' THEN
    RAISE EXCEPTION 'Unreserved card order status changed despite the financial gate.';
  END IF;

  BEGIN
    PERFORM * FROM private.create_card_payment_attempt(
      '00000000-0000-0000-0000-000000000403', 'sn-test-card-pricing-blocked', 0, 'synthetic-test-pricing-policy'
    );
    RAISE EXCEPTION 'Unresolved customer pricing unexpectedly allowed card authorization.';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  UPDATE private.card_payment_pricing_policy
     SET status = 'confirmed', approval_reference = 'synthetic-test-pricing-policy',
         provider_fee_bearer = 'account', updated_at = pg_catalog.now()
   WHERE policy_key = 'active';

  BEGIN
    PERFORM * FROM private.create_card_payment_attempt(
      '00000000-0000-0000-0000-000000000403', 'sn-test-card-0001', 0, 'synthetic-test-pricing-policy'
    );
    RAISE EXCEPTION 'Unverified subaccount mapping unexpectedly passed.';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  -- Synthetic evidence only; no live business bank details are used.
  INSERT INTO private.paystack_business_subaccount_mappings (
    business_id, subaccount_code, verification_status, verification_reference, verified_by, verified_at
  ) VALUES (
    '00000000-0000-0000-0000-000000000302', 'ACCT_SYNTHETIC302',
    'verified', 'synthetic-bank-check-302', '00000000-0000-0000-0000-000000000102', pg_catalog.now()
  );
  BEGIN
    PERFORM * FROM public.storenest_payment_create_attempt(
      '00000000-0000-0000-0000-000000000403', 'sn-test-invalid-pricing', 0, 'wrong-reference'
    );
    RAISE EXCEPTION 'Accepted mismatched policy reference.';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  BEGIN
    PERFORM * FROM public.storenest_payment_create_attempt(
      '00000000-0000-0000-0000-000000000403', 'sn-test-invalid-pricing', 1, 'synthetic-test-pricing-policy'
    );
    RAISE EXCEPTION 'Accepted nonzero adjustment.';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  SELECT * INTO v_attempt FROM public.storenest_payment_create_attempt(
    '00000000-0000-0000-0000-000000000403', 'sn-test-card-0001', 0, 'synthetic-test-pricing-policy'
  );
  IF v_attempt.amount_cents <> 20000 OR v_attempt.order_subtotal_cents <> 20000
     OR v_attempt.customer_price_adjustment_cents <> 0
     OR v_attempt.current_store_commission_cents <> 1000
     OR v_attempt.recovered_fee_cents <> 500 OR v_attempt.platform_settlement_cents <> 1500
     OR v_attempt.business_settlement_cents <> 18500 THEN
    RAISE EXCEPTION 'R200 synthetic allocation did not reconcile the order, zero customer adjustment, StoreNest fees, and business earnings.';
  END IF;
  BEGIN
    PERFORM * FROM private.record_card_funds_reserved(
      v_attempt.provider_reference, 'auth-event-bad', 19999, 'ZAR', pg_catalog.now() + interval '5 days', repeat('a', 64)
    );
    RAISE EXCEPTION 'Incorrect authorization amount was accepted.';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  -- Simulate a stale failed order from an earlier attempt; verified reservation
  -- must atomically synchronize it back to pending without completing it.
  UPDATE public.storefront_orders SET payment_status = 'failed'
   WHERE id = '00000000-0000-0000-0000-000000000403';
  SELECT * INTO v_result FROM public.storenest_payment_record_funds_reserved(
    v_attempt.provider_reference, 'auth-event-1', 20000, 'ZAR', pg_catalog.now() + interval '5 days', repeat('a', 64)
  );
  IF v_result.payment_state <> 'funds_reserved' OR v_result.duplicate THEN RAISE EXCEPTION 'Funds reservation did not record.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.storefront_orders
       WHERE id = '00000000-0000-0000-0000-000000000403'
         AND payment_status = 'pending' AND status = 'new') THEN
    RAISE EXCEPTION 'Verified reservation did not synchronize failed order to pending.';
  END IF;
  SELECT * INTO v_result FROM public.storenest_payment_record_funds_reserved(
    v_attempt.provider_reference, 'auth-event-1', 20000, 'ZAR', pg_catalog.now() + interval '5 days', repeat('a', 64)
  );
  IF NOT v_result.duplicate THEN RAISE EXCEPTION 'Duplicate authorization notification was not idempotent.'; END IF;

  -- Ready status alone and an incorrect PIN never authorize capture.
  UPDATE public.storefront_orders SET status = 'ready' WHERE id = '00000000-0000-0000-0000-000000000403';
  PERFORM pg_catalog.set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000102', true);
  SELECT * INTO v_result FROM storenest_private.verify_storefront_order_collection_pin(
    '00000000-0000-0000-0000-000000000403', '999999'
  );
  SELECT * INTO v_capture FROM public.storenest_payment_claim_capture('00000000-0000-0000-0000-000000000403');
  IF v_capture.decision <> 'not_eligible'
     OR EXISTS (SELECT 1 FROM private.card_capture_attempts WHERE payment_attempt_id = v_attempt.payment_attempt_id) THEN
    RAISE EXCEPTION 'Incorrect PIN or ready state created a capture request.';
  END IF;
  IF EXISTS (SELECT 1 FROM private.platform_fee_obligations WHERE source_order_id = '00000000-0000-0000-0000-000000000402' AND fee_status <> 'outstanding') THEN
    RAISE EXCEPTION 'Old fee was collected at authorization instead of settlement.';
  END IF;
  SELECT * INTO v_result FROM storenest_private.verify_storefront_order_collection_pin(
    '00000000-0000-0000-0000-000000000403', '333333'
  );
  IF NOT v_result.verified THEN RAISE EXCEPTION 'Valid card order PIN was not accepted.'; END IF;
  BEGIN
    SELECT * INTO v_result FROM storenest_private.verify_storefront_order_collection_pin(
      '00000000-0000-0000-0000-000000000403', '333333'
    );
    RAISE EXCEPTION 'Consumed card collection PIN was accepted twice.';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  SELECT * INTO v_capture FROM private.claim_card_capture_after_collection('00000000-0000-0000-0000-000000000403');
  IF v_capture.decision <> 'claimed' OR v_capture.amount_cents <> 20000 THEN RAISE EXCEPTION 'PIN-confirmed capture was not claimed.'; END IF;
  SELECT * INTO v_result FROM public.storenest_payment_claim_capture('00000000-0000-0000-0000-000000000403');
  IF v_result.decision <> 'duplicate' THEN RAISE EXCEPTION 'Duplicate PIN/capture request created a second capture.'; END IF;
  SELECT * INTO v_result FROM private.record_card_capture_uncertainty(
    v_capture.capture_attempt_id, 'timeout'
  );
  IF v_result.payment_state <> 'capture_ongoing'
     OR (SELECT capture_state FROM private.card_capture_attempts WHERE id = v_capture.capture_attempt_id) <> 'uncertain' THEN
    RAISE EXCEPTION 'A transport timeout was not kept distinct from a successful capture.';
  END IF;
  SELECT * INTO v_result FROM private.claim_card_capture_after_collection('00000000-0000-0000-0000-000000000403');
  IF v_result.decision <> 'duplicate' THEN RAISE EXCEPTION 'An uncertain capture was automatically retried.'; END IF;

  BEGIN
    PERFORM * FROM private.record_card_capture_result(
      v_capture.capture_attempt_id, 'capture-event-bad', 'paystack-tx-403',
      v_capture.provider_reference, 19999, 'ZAR', 'captured', repeat('b', 64)
    );
    RAISE EXCEPTION 'Incorrect capture amount was accepted.';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  SELECT * INTO v_result FROM private.record_card_capture_result(
    v_capture.capture_attempt_id, 'capture-event-1', 'paystack-tx-403',
    v_capture.provider_reference, 20000, 'ZAR', 'captured', repeat('b', 64)
  );
  IF v_result.payment_state <> 'payment_captured'
     OR (SELECT payment_status FROM public.storefront_orders WHERE id = '00000000-0000-0000-0000-000000000403') <> 'paid' THEN
    RAISE EXCEPTION 'Verified capture did not mark the order paid.';
  END IF;
  SELECT * INTO v_result FROM private.record_card_capture_result(
    v_capture.capture_attempt_id, 'capture-event-duplicate-2', 'paystack-tx-403',
    v_capture.provider_reference, 20000, 'ZAR', 'captured', repeat('b', 64)
  );
  IF NOT v_result.duplicate
     OR v_result.payment_state <> 'payment_captured'
     OR (SELECT settlement_state FROM private.card_payment_attempts WHERE id = v_attempt.payment_attempt_id) <> 'pending' THEN
    RAISE EXCEPTION 'A later duplicate capture event changed capture or settlement recognition.';
  END IF;
  IF (SELECT fee_status FROM private.platform_fee_obligations WHERE source_order_id = '00000000-0000-0000-0000-000000000402') <> 'outstanding' THEN
    RAISE EXCEPTION 'Captured payment alone recognized a StoreNest fee.';
  END IF;

  BEGIN
    PERFORM * FROM private.record_card_settlement_confirmation(
      v_attempt.payment_attempt_id, 'settlement-event-bad', v_attempt.provider_reference,
      'paystack-tx-403', 20000, 'ZAR', 1499, 18501, 935, 18500, 65,
      'settle-platform-bad', 'success', 'settle-business-bad', 'success',
      'ACCT_SYNTHETIC302', repeat('c', 64)
    );
    RAISE EXCEPTION 'Mismatched platform/business gross shares were accepted.';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  BEGIN
    PERFORM * FROM private.record_card_settlement_confirmation(
      v_attempt.payment_attempt_id, 'settlement-event-pending', v_attempt.provider_reference,
      'paystack-tx-403', 20000, 'ZAR', 1500, 18500, 936, 18500, 564,
      'settle-platform-pending', 'pending', 'settle-business-pending', 'success',
      'ACCT_SYNTHETIC302', repeat('c', 64)
    );
    RAISE EXCEPTION 'A pending payout was recorded as a confirmed settlement.';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  SELECT * INTO v_settlement FROM private.record_card_settlement_failure(
    v_attempt.payment_attempt_id, 'settlement-failed-event-1', v_attempt.provider_reference,
    'paystack-tx-403', 'business', 20000, 'ZAR', repeat('c', 64)
  );
  IF v_settlement.settlement_state <> 'failed' OR v_settlement.duplicate
     OR (SELECT fee_status FROM private.platform_fee_obligations WHERE source_order_id = '00000000-0000-0000-0000-000000000402') <> 'outstanding'
     OR EXISTS (SELECT 1 FROM private.platform_fee_obligations WHERE source_order_id = '00000000-0000-0000-0000-000000000403')
     OR EXISTS (SELECT 1 FROM private.publisher_commissions WHERE source_order_id = '00000000-0000-0000-0000-000000000403')
     OR (SELECT financial_resolution_required FROM private.card_payment_attempts WHERE id = v_attempt.payment_attempt_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'A failed settlement collected StoreNest fees or publisher commissions.';
  END IF;
  SELECT * INTO v_settlement FROM private.record_card_settlement_failure(
    v_attempt.payment_attempt_id, 'settlement-failed-event-1', v_attempt.provider_reference,
    'paystack-tx-403', 'business', 20000, 'ZAR', repeat('c', 64)
  );
  IF NOT v_settlement.duplicate THEN RAISE EXCEPTION 'Duplicate settlement failure was not idempotent.'; END IF;

  SELECT * INTO v_settlement FROM private.record_card_settlement_confirmation(
    v_attempt.payment_attempt_id, 'settlement-event-1', v_attempt.provider_reference,
    'paystack-tx-403', 20000, 'ZAR', 1500, 18500, 936, 18500, 564,
    'settle-platform-1', 'success', 'settle-business-1', 'success',
    'ACCT_SYNTHETIC302', repeat('c', 64)
  );
  IF v_settlement.settlement_state <> 'confirmed' OR v_settlement.duplicate
     OR (SELECT financial_resolution_required FROM private.card_payment_attempts WHERE id = v_attempt.payment_attempt_id) IS NOT FALSE THEN
    RAISE EXCEPTION 'Verified settlement did not reconcile or close the prior failure review.';
  END IF;
  SELECT * INTO v_settlement FROM private.record_card_settlement_confirmation(
    v_attempt.payment_attempt_id, 'settlement-event-1', v_attempt.provider_reference,
    'paystack-tx-403', 20000, 'ZAR', 1500, 18500, 936, 18500, 564,
    'settle-platform-1', 'success', 'settle-business-1', 'success',
    'ACCT_SYNTHETIC302', repeat('c', 64)
  );
  IF NOT v_settlement.duplicate THEN RAISE EXCEPTION 'Duplicate settlement notification was not idempotent.'; END IF;

  IF (SELECT amount_collected FROM private.platform_fee_obligations WHERE source_order_id = '00000000-0000-0000-0000-000000000402') <> 5.00
     OR (SELECT fee_status FROM private.platform_fee_obligations WHERE source_order_id = '00000000-0000-0000-0000-000000000402') <> 'collected'
     OR (SELECT amount_collected FROM private.platform_fee_obligations WHERE source_order_id = '00000000-0000-0000-0000-000000000403') <> 10.00
     OR (SELECT fee_status FROM private.platform_fee_obligations WHERE source_order_id = '00000000-0000-0000-0000-000000000403') <> 'collected' THEN
    RAISE EXCEPTION 'Verified settlement did not collect exactly R5 old fee and R10 current fee.';
  END IF;
  IF (SELECT status FROM private.publisher_commissions WHERE source_order_id = '00000000-0000-0000-0000-000000000402') <> 'earned'
     OR (SELECT commission_amount FROM private.publisher_commissions WHERE source_order_id = '00000000-0000-0000-0000-000000000403') <> 1.50 THEN
    RAISE EXCEPTION 'Publisher earnings did not follow confirmed fee collection at existing rates.';
  END IF;
  IF (SELECT cost_allocation_status FROM private.card_payment_settlements WHERE payment_attempt_id = v_attempt.payment_attempt_id) <> 'unresolved'
     OR (SELECT unallocated_settlement_difference_cents FROM private.card_payment_settlements WHERE payment_attempt_id = v_attempt.payment_attempt_id) <> 564 THEN
    RAISE EXCEPTION 'Provider cost allocation was decided instead of recorded as unresolved.';
  END IF;

  -- A verified dispute changes its status and opens review; it does not silently rewrite fee or publisher ledgers.
  SELECT * INTO v_result FROM private.record_card_payment_resolution(
    v_attempt.payment_attempt_id, 'dispute-event-1', v_attempt.provider_reference,
    'disputed', 20000, 'ZAR', repeat('d', 64)
  );
  IF v_result.payment_state <> 'disputed'
     OR (SELECT financial_resolution_required FROM private.card_payment_attempts WHERE id = v_attempt.payment_attempt_id) IS NOT TRUE
     OR (SELECT status FROM private.publisher_commissions WHERE source_order_id = '00000000-0000-0000-0000-000000000403') <> 'earned' THEN
    RAISE EXCEPTION 'Dispute status was not retained for controlled review.';
  END IF;

  -- A card order cannot be marked paid by a browser-facing order update.
  INSERT INTO public.storefront_orders (
    id, business_id, customer_name, contact_phone, payment_method, payment_status, status, items, subtotal
  ) VALUES (
    '00000000-0000-0000-0000-000000000404', '00000000-0000-0000-0000-000000000302',
    'Unverified Customer', '+27000000004', 'card', 'unpaid', 'new', '[]', 20.00
  );
  BEGIN
    UPDATE public.storefront_orders SET payment_status = 'paid'
     WHERE id = '00000000-0000-0000-0000-000000000404';
    RAISE EXCEPTION 'Card order was marked paid without capture evidence.';
  EXCEPTION WHEN SQLSTATE '23514' THEN NULL;
  END;

  -- A failed attempt before reservation may be retried. A reserved attempt is
  -- blocked until provider-confirmed release.
  SELECT * INTO v_attempt FROM private.create_card_payment_attempt(
    '00000000-0000-0000-0000-000000000404', 'sn-test-card-fail-0404', 0, 'synthetic-test-pricing-policy'
  );
  PERFORM * FROM private.record_card_payment_resolution(
    v_attempt.payment_attempt_id, 'failed-event-404', v_attempt.provider_reference,
    'payment_failed', 2000, 'ZAR', repeat('e', 64)
  );
  IF EXISTS (
    SELECT 1 FROM private.fee_recovery_reservations AS reservation
    WHERE reservation.payment_attempt_id = v_attempt.payment_attempt_id
      AND reservation.reservation_state <> 'released'
  ) THEN
    RAISE EXCEPTION 'A verified pre-reservation failure left old fee recovery locked.';
  END IF;
  SELECT * INTO v_result FROM private.create_card_payment_attempt(
    '00000000-0000-0000-0000-000000000404', 'sn-test-card-retry-0404', 0, 'synthetic-test-pricing-policy'
  );
  IF v_result.payment_attempt_id IS NULL OR v_result.amount_cents <> 2000 THEN
    RAISE EXCEPTION 'A verified pre-authorization failure blocked a safe retry.';
  END IF;

  INSERT INTO public.storefront_orders (
    id, business_id, customer_name, contact_phone, payment_method, payment_status, status, items, subtotal
  ) VALUES (
    '00000000-0000-0000-0000-000000000405', '00000000-0000-0000-0000-000000000302',
    'Cancelled Customer', '+27000000005', 'card', 'pending', 'new', '[]', 50.00
  );
  SELECT * INTO v_attempt FROM private.create_card_payment_attempt(
    '00000000-0000-0000-0000-000000000405', 'sn-test-card-cancel-0405', 0, 'synthetic-test-pricing-policy'
  );
  PERFORM * FROM private.record_card_funds_reserved(
    v_attempt.provider_reference, 'cancel-auth-405', 5000, 'ZAR', pg_catalog.now() + interval '5 days', repeat('f', 64)
  );
  UPDATE public.storefront_orders SET status = 'cancelled' WHERE id = '00000000-0000-0000-0000-000000000405';
  SELECT * INTO v_result FROM private.record_card_authorization_release(
    v_attempt.payment_attempt_id, 'release-event-405', v_attempt.provider_reference,
    5000, 'ZAR', repeat('f', 64)
  );
  IF v_result.payment_state <> 'authorization_released' THEN
    RAISE EXCEPTION 'A cancelled order authorization was not released after provider evidence.';
  END IF;

  -- A failed capture after PIN confirmation remains a distinct unresolved financial case.
  -- The preparation gate must reject a card order inserted directly into a ready state.
  BEGIN
    INSERT INTO public.storefront_orders (
      id, business_id, customer_name, contact_phone, payment_method, payment_status, status, items, subtotal
    ) VALUES (
      '00000000-0000-0000-0000-000000000406', '00000000-0000-0000-0000-000000000302',
      'Capture Failure Customer', '+27000000006', 'card', 'pending', 'ready', '[]', 30.00
    );
    RAISE EXCEPTION 'Card order was inserted as ready without a verified reservation.';
  EXCEPTION WHEN SQLSTATE '23514' THEN NULL;
  END;

  INSERT INTO public.storefront_orders (
    id, business_id, customer_name, contact_phone, payment_method, payment_status, status, items, subtotal
  ) VALUES (
    '00000000-0000-0000-0000-000000000406', '00000000-0000-0000-0000-000000000302',
    'Capture Failure Customer', '+27000000006', 'card', 'pending', 'new', '[]', 30.00
  );
  UPDATE storenest_private.storefront_order_collection_pins SET pin_value = '666666'
   WHERE order_id = '00000000-0000-0000-0000-000000000406';
  SELECT * INTO v_attempt FROM private.create_card_payment_attempt(
    '00000000-0000-0000-0000-000000000406', 'sn-test-card-capture-failed-0406', 0, 'synthetic-test-pricing-policy'
  );
  PERFORM * FROM private.record_card_funds_reserved(
    v_attempt.provider_reference, 'auth-event-406', 3000, 'ZAR', pg_catalog.now() + interval '5 days', repeat('a', 64)
  );
  UPDATE public.storefront_orders SET status = 'ready'
   WHERE id = '00000000-0000-0000-0000-000000000406';
  PERFORM pg_catalog.set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000102', true);
  PERFORM * FROM storenest_private.verify_storefront_order_collection_pin(
    '00000000-0000-0000-0000-000000000406', '666666'
  );
  SELECT * INTO v_capture FROM private.claim_card_capture_after_collection('00000000-0000-0000-0000-000000000406');
  SELECT * INTO v_result FROM private.record_card_capture_result(
    v_capture.capture_attempt_id, 'capture-event-failed-406', NULL,
    v_capture.provider_reference, 3000, 'ZAR', 'failed', repeat('b', 64)
  );
  IF v_result.payment_state <> 'capture_failed'
     OR (SELECT payment_status FROM public.storefront_orders WHERE id = '00000000-0000-0000-0000-000000000406') <> 'failed'
     OR (SELECT financial_resolution_required FROM private.card_payment_attempts WHERE id = v_attempt.payment_attempt_id) IS NOT TRUE
     OR EXISTS (SELECT 1 FROM private.platform_fee_obligations WHERE source_order_id = '00000000-0000-0000-0000-000000000406') THEN
    RAISE EXCEPTION 'Capture failure was conflated with payment success or collected StoreNest fees.';
  END IF;

  IF has_function_privilege('authenticated', 'private.claim_card_capture_after_collection(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.record_card_settlement_confirmation(uuid,text,text,text,bigint,text,bigint,bigint,bigint,bigint,bigint,text,text,text,text,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Authenticated browser role can execute server-only card financial operations.';
  END IF;
  IF has_function_privilege('anon', 'public.storenest_payment_create_attempt(uuid,text,bigint,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.storenest_payment_create_attempt(uuid,text,bigint,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.storenest_payment_claim_capture(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.storenest_payment_record_settlement_confirmation(uuid,text,text,text,bigint,text,bigint,bigint,bigint,bigint,bigint,text,text,text,text,text,text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.storenest_payment_create_attempt(uuid,text,bigint,text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.storenest_payment_claim_capture(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.storenest_payment_record_settlement_confirmation(uuid,text,text,text,bigint,text,bigint,bigint,bigint,bigint,bigint,text,text,text,text,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Payment RPC wrappers are not restricted to the server role.';
  END IF;
END;
$test$;

SELECT 'synthetic_card_financial_ledger_tests_passed' AS result;
