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
