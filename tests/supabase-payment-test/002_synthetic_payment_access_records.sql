-- Synthetic data for isolated hosted-payment Preview checks only.
-- The five auth users cannot sign in: no password credentials are assigned.
BEGIN;

INSERT INTO auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
VALUES
  ('10000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'paytest-customer-a@example.test', pg_catalog.now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Synthetic Customer A"}'::jsonb),
  ('10000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'paytest-owner-a@example.test', pg_catalog.now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Synthetic Owner A"}'::jsonb),
  ('10000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'paytest-owner-b@example.test', pg_catalog.now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Synthetic Owner B"}'::jsonb),
  ('10000000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'paytest-publisher-a@example.test', pg_catalog.now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Synthetic Publisher A"}'::jsonb),
  ('10000000-0000-4000-8000-000000000005', 'authenticated', 'authenticated', 'paytest-publisher-b@example.test', pg_catalog.now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Synthetic Publisher B"}'::jsonb)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.customer_profiles (user_id, profile_name, place, exact_address)
VALUES ('10000000-0000-4000-8000-000000000001', 'Synthetic Customer A', 'Test Town', 'Synthetic test address')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO public.publisher_profiles (id, user_id, display_name, referral_code, status)
VALUES
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004', 'Synthetic Publisher A', 'PAYTESTA01', 'active'),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000005', 'Synthetic Publisher B', 'PAYTESTB01', 'active')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.business_owner_profiles (user_id, full_name, referred_by_publisher_id)
VALUES
  ('10000000-0000-4000-8000-000000000002', 'Synthetic Owner A', '20000000-0000-4000-8000-000000000001'),
  ('10000000-0000-4000-8000-000000000003', 'Synthetic Owner B', '20000000-0000-4000-8000-000000000002')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO public.businesses (id, owner_id, name, slug, category, is_published)
VALUES
  ('30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', 'Synthetic Store A', 'paytest-store-a', 'other', true),
  ('30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000003', 'Synthetic Store B', 'paytest-store-b', 'other', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.business_items (id, business_id, item_type, name, description, price, is_available)
VALUES
  ('40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 'product', 'Synthetic Item A', 'Test fixture only', 50.00, true),
  ('40000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000002', 'product', 'Synthetic Item B', 'Test fixture only', 80.00, true)
ON CONFLICT (id) DO NOTHING;

-- Use a synthetic customer claim so the existing checkout triggers attach the
-- expected account and issue per-order collection PINs. No PIN values are read.
SELECT pg_catalog.set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
INSERT INTO public.storefront_orders (
  id, business_id, tracking_token, analytics_session_id, customer_name,
  contact_phone, contact_email, payment_method, payment_status, status, items
)
VALUES
  ('50000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000001', NULL,
   'Synthetic Customer A', '+27000000001', 'paytest-customer-a@example.test', 'card', 'pending', 'new',
   '[{"item_id":"40000000-0000-4000-8000-000000000001","quantity":1,"selection":{},"note":""}]'::jsonb),
  ('50000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000002', '60000000-0000-4000-8000-000000000002', NULL,
   'Synthetic Customer A', '+27000000001', 'paytest-customer-a@example.test', 'card', 'pending', 'new',
   '[{"item_id":"40000000-0000-4000-8000-000000000002","quantity":1,"selection":{},"note":""}]'::jsonb)
ON CONFLICT (id) DO NOTHING;

-- Separate test-only ledger evidence exercises Publisher referral scoping.
-- These are explicitly marked is_test and are not connected to card captures.
INSERT INTO private.publisher_commission_test_transactions (id)
VALUES
  ('70000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000000002')
ON CONFLICT (id) DO NOTHING;

INSERT INTO private.platform_fee_obligations (
  id, source_test_transaction_id, business_owner_user_id, business_id,
  publisher_id, business_name_snapshot, order_amount, platform_fee_rate,
  platform_fee_amount, amount_collected, fee_status, is_test
)
VALUES
  ('71000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'Synthetic Store A', 50.00, 0.05, 2.50, 0.00, 'outstanding', true),
  ('71000000-0000-4000-8000-000000000002', '70000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000003', '30000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 'Synthetic Store B', 80.00, 0.05, 4.00, 0.00, 'outstanding', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO private.publisher_commissions (
  id, platform_fee_obligation_id, source_test_transaction_id,
  publisher_id, business_owner_user_id, business_id, business_name_snapshot,
  payment_method, commission_rate, commission_amount, status, is_test
)
VALUES
  ('72000000-0000-4000-8000-000000000001', '71000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000001', 'Synthetic Store A', 'card', 0.15, 0.38, 'pending', true),
  ('72000000-0000-4000-8000-000000000002', '71000000-0000-4000-8000-000000000002', '70000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000003', '30000000-0000-4000-8000-000000000002', 'Synthetic Store B', 'card', 0.15, 0.60, 'pending', true)
ON CONFLICT (id) DO NOTHING;

COMMIT;
