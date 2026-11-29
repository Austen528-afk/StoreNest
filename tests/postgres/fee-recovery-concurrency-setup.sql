-- Isolated seed for two simultaneous card attempts against one R5 obligation.
INSERT INTO auth.users (id) VALUES ('00000000-0000-0000-0000-000000000103');
INSERT INTO public.business_owner_profiles (user_id, full_name, referred_by_publisher_id)
VALUES ('00000000-0000-0000-0000-000000000103', 'Concurrency owner', NULL);
INSERT INTO public.businesses (id, owner_id, name)
VALUES ('00000000-0000-0000-0000-000000000303', '00000000-0000-0000-0000-000000000103', 'Concurrency Store');
INSERT INTO private.paystack_business_subaccount_mappings (
  business_id, subaccount_code, verification_status, verification_reference, verified_by, verified_at
) VALUES (
  '00000000-0000-0000-0000-000000000303', 'ACCT_CONCURRENT303',
  'verified', 'synthetic-concurrency-bank-check', '00000000-0000-0000-0000-000000000103', pg_catalog.now()
);
INSERT INTO public.storefront_orders (
  id, business_id, customer_name, contact_phone, payment_method, payment_status, status, items, subtotal
) VALUES
  ('00000000-0000-0000-0000-000000000411', '00000000-0000-0000-0000-000000000303', 'Cash Seed', '+27000000011', 'pay_on_collection', 'paid', 'completed', '[]', 100.00),
  ('00000000-0000-0000-0000-000000000412', '00000000-0000-0000-0000-000000000303', 'Concurrent A', '+27000000012', 'card', 'pending', 'new', '[]', 200.00),
  ('00000000-0000-0000-0000-000000000413', '00000000-0000-0000-0000-000000000303', 'Concurrent B', '+27000000013', 'card', 'pending', 'new', '[]', 200.00);
SELECT private.record_storefront_order_publisher_commission('00000000-0000-0000-0000-000000000411');
UPDATE private.card_payment_pricing_policy
   SET status = 'confirmed', approval_reference = 'synthetic-test-pricing-policy',
       provider_fee_bearer = 'account', updated_at = pg_catalog.now()
 WHERE policy_key = 'active';

-- Independent card order for a genuine two-session capture-claim race.
INSERT INTO auth.users (id) VALUES ('00000000-0000-0000-0000-000000000104');
INSERT INTO public.business_owner_profiles (user_id, full_name, referred_by_publisher_id)
VALUES ('00000000-0000-0000-0000-000000000104', 'Capture concurrency owner', NULL);
INSERT INTO public.businesses (id, owner_id, name)
VALUES ('00000000-0000-0000-0000-000000000304', '00000000-0000-0000-0000-000000000104', 'Capture Concurrency Store');
INSERT INTO private.paystack_business_subaccount_mappings (
  business_id, subaccount_code, verification_status, verification_reference, verified_by, verified_at
) VALUES (
  '00000000-0000-0000-0000-000000000304', 'ACCT_CAPTURE304',
  'verified', 'synthetic-capture-bank-check', '00000000-0000-0000-0000-000000000104', pg_catalog.now()
);
INSERT INTO public.storefront_orders (
  id, business_id, customer_name, contact_phone, payment_method, payment_status, status, items, subtotal
) VALUES (
  '00000000-0000-0000-0000-000000000414', '00000000-0000-0000-0000-000000000304',
  'Concurrent Capture Customer', '+27000000014', 'card', 'pending', 'new', '[]', 100.00
);
UPDATE storenest_private.storefront_order_collection_pins
   SET pin_value = '414141'
 WHERE order_id = '00000000-0000-0000-0000-000000000414';
DO $capture_seed$
DECLARE
  v_attempt record;
  v_reserved record;
  v_pin record;
BEGIN
  SELECT * INTO v_attempt FROM private.create_card_payment_attempt(
    '00000000-0000-0000-0000-000000000414', 'sn-concurrent-capture-0414', 564, 'synthetic-test-pricing-policy'
  );
  SELECT * INTO v_reserved FROM private.record_card_funds_reserved(
    v_attempt.provider_reference, 'auth-concurrent-capture-0414', 10564, 'ZAR',
    pg_catalog.now() + interval '5 days', repeat('a', 64)
  );
  IF v_reserved.payment_state <> 'funds_reserved' THEN
    RAISE EXCEPTION 'Concurrent capture seed authorization was not reserved.';
  END IF;
  UPDATE public.storefront_orders
     SET status = 'ready'
   WHERE id = '00000000-0000-0000-0000-000000000414';
  PERFORM pg_catalog.set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000104', true);
  SELECT * INTO v_pin FROM storenest_private.verify_storefront_order_collection_pin(
    '00000000-0000-0000-0000-000000000414', '414141'
  );
  IF NOT v_pin.verified OR v_pin.status <> 'completed' THEN
    RAISE EXCEPTION 'Concurrent capture seed did not consume a valid collection PIN.';
  END IF;
END;
$capture_seed$;
