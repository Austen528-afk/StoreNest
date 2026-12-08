-- TEST ONLY. Read-only derived grant metadata from Primary, 2026-12-08.
-- No production/DEMO S changes. Existing test grants reset to reflect Primary.
REVOKE ALL PRIVILEGES ON TABLE public.business_items FROM anon, authenticated, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.business_owner_profiles FROM anon, authenticated, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.businesses FROM anon, authenticated, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.customer_profiles FROM anon, authenticated, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.service_booking_requests FROM anon, authenticated, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.storefront_orders FROM anon, authenticated, service_role;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.business_items TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.business_items TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.business_items TO service_role;
GRANT DELETE, REFERENCES, SELECT, TRIGGER, TRUNCATE ON TABLE public.business_owner_profiles TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.business_owner_profiles TO service_role;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.businesses TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.businesses TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.businesses TO service_role;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.customer_profiles TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.customer_profiles TO service_role;
GRANT INSERT ON TABLE public.service_booking_requests TO anon;
GRANT INSERT, SELECT ON TABLE public.service_booking_requests TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.service_booking_requests TO service_role;
GRANT INSERT, SELECT ON TABLE public.storefront_orders TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.storefront_orders TO service_role;
