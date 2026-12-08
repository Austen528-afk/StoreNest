-- TEST ONLY: verify production-equivalent grants against Primary metadata
-- without changing any StoreNest or Supabase production object.
DO $$
BEGIN
 IF has_table_privilege('authenticated','public.service_booking_requests','UPDATE') THEN
   RAISE EXCEPTION 'Production booking UPDATE unexpectedly granted to authenticated';
 END IF;
 IF NOT has_table_privilege('authenticated','public.service_booking_requests','SELECT, INSERT') THEN
   RAISE EXCEPTION 'Expected authenticated booking SELECT/INSERT unavailable';
 END IF;
 IF has_table_privilege('authenticated','public.storefront_orders','UPDATE') THEN
   RAISE EXCEPTION 'Production cash-order UPDATE unexpectedly granted to authenticated';
 END IF;
 IF NOT has_table_privilege('authenticated','public.storefront_orders','SELECT, INSERT') THEN
   RAISE EXCEPTION 'Expected authenticated storefront orders SELECT/INSERT unavailable';
 END IF;
 IF NOT has_table_privilege('service_role','public.service_booking_requests','UPDATE') THEN
   RAISE EXCEPTION 'Service role unexpectedly denied booking UPDATE';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                WHERE n.nspname='public' AND c.relname='service_booking_requests' AND c.relrowsecurity) THEN
   RAISE EXCEPTION 'Booking RLS disabled';
 END IF;
 RAISE NOTICE 'Production-equivalent booking, order and RLS permission checks passed';
END $$;
