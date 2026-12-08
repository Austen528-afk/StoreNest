-- Production-mode code-only release compatibility.
-- Run in disposable PostgreSQL after existing StoreNest migrations and BEFORE
-- the six Paystack migrations. No real records or payment requests.
BEGIN;
DO $check$
BEGIN
 IF to_regclass('public.storefront_orders') IS NULL OR to_regclass('public.service_booking_requests') IS NULL
 OR to_regclass('public.businesses') IS NULL OR to_regclass('public.business_items') IS NULL
 OR to_regclass('public.business_owner_profiles') IS NULL OR to_regclass('public.customer_profiles') IS NULL
 THEN RAISE EXCEPTION 'Existing StoreNest account, catalogue, order or booking schema missing'; END IF;
 IF to_regclass('private.card_payment_attempts') IS NOT NULL
 OR to_regclass('private.card_capture_attempts') IS NOT NULL
 OR to_regclass('private.card_settlements') IS NOT NULL
 THEN RAISE EXCEPTION 'Paystack financial schema unexpectedly present in code-only baseline'; END IF;
 IF to_regprocedure('public.confirm_storefront_order_cash_payment(uuid)') IS NULL
 OR to_regprocedure('storenest_private.confirm_storefront_order_cash_payment(uuid)') IS NULL
 THEN RAISE EXCEPTION 'Existing cash payment confirmation RPC missing'; END IF;
 IF to_regprocedure('public.update_storefront_order_status(uuid,text)') IS NULL
 THEN RAISE EXCEPTION 'Existing order status RPC missing'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='verify_appointment_pin')
 THEN RAISE EXCEPTION 'Booking PIN function missing'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='storenest_private' AND p.proname='verify_storefront_order_collection_pin')
 THEN RAISE EXCEPTION 'Collection PIN function missing'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relname='storefront_orders' AND n.nspname='public' AND c.relrowsecurity)
 OR NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relname='service_booking_requests' AND n.nspname='public' AND c.relrowsecurity)
 THEN RAISE EXCEPTION 'Order or booking RLS missing'; END IF;
 RAISE NOTICE 'Code-only production baseline retains cash, ordering, booking and PIN schema; no Paystack financial tables';
END $check$;
ROLLBACK;
