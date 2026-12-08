-- Isolated CI compatibility fixture only; metadata copied read-only from Primary.
-- Never apply this file to Primary or DEMO S.
CREATE OR REPLACE FUNCTION public.hq_publisher_commission_totals()
 RETURNS TABLE(publisher_id uuid, publisher_name text, commission_earned numeric, commission_pending numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select p.id,
         p.display_name,
         coalesce(pg_catalog.sum(c.commission_amount) filter (where c.status = 'earned'), 0)::numeric,
         coalesce(pg_catalog.sum(c.commission_amount) filter (where c.status = 'pending'), 0)::numeric
  from public.publisher_profiles as p
  left join private.publisher_commissions as c
    on c.publisher_id = p.id
   and c.is_test = false
  group by p.id, p.display_name
  order by p.display_name;
$function$;

REVOKE ALL ON FUNCTION private.get_my_publisher_commission_records() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.get_my_publisher_commission_records() TO authenticated;

REVOKE ALL ON FUNCTION private.get_my_publisher_commission_summary() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.get_my_publisher_commission_summary() TO authenticated;

REVOKE ALL ON FUNCTION private.get_platform_admin_publisher_commission_report() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.get_platform_admin_publisher_commission_report() TO authenticated;

REVOKE ALL ON FUNCTION private.guard_publisher_commission_earned() FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION private.record_completed_card_order_financials() FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION private.record_storefront_order_publisher_commission(p_order_id uuid) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION private.record_test_publisher_commission(p_test_transaction_id uuid) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION private.run_publisher_commission_test_1() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.run_publisher_commission_test_1() TO authenticated;

REVOKE ALL ON FUNCTION public.attach_storefront_order_customer_profile() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.attach_storefront_order_customer_profile() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.attach_storefront_order_customer_profile() TO anon;
GRANT EXECUTE ON FUNCTION public.attach_storefront_order_customer_profile() TO authenticated;
GRANT EXECUTE ON FUNCTION public.attach_storefront_order_customer_profile() TO service_role;

REVOKE ALL ON FUNCTION public.confirm_appointment_payment(p_id uuid, p_amount numeric, p_version timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_appointment_payment(p_id uuid, p_amount numeric, p_version timestamp with time zone) TO authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_appointment_payment(p_id uuid, p_amount numeric, p_version timestamp with time zone) TO service_role;

REVOKE ALL ON FUNCTION public.confirm_storefront_order_cash_payment(p_order_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_storefront_order_cash_payment(p_order_id uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_storefront_order_cash_payment(p_order_id uuid) TO service_role;

REVOKE ALL ON FUNCTION public.get_facebook_api_configuration_status() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_facebook_api_configuration_status() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_facebook_api_configuration_status() TO service_role;

REVOKE ALL ON FUNCTION public.get_my_publisher_commission_records() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_publisher_commission_records() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_publisher_commission_records() TO service_role;

REVOKE ALL ON FUNCTION public.get_my_publisher_commission_summary() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_publisher_commission_summary() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_publisher_commission_summary() TO service_role;

REVOKE ALL ON FUNCTION public.get_platform_admin_publisher_commission_report() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_platform_admin_publisher_commission_report() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_platform_admin_publisher_commission_report() TO service_role;

REVOKE ALL ON FUNCTION public.get_service_booking_progress(p_booking_id uuid, p_tracking_token uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_service_booking_progress(p_booking_id uuid, p_tracking_token uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.get_service_booking_progress(p_booking_id uuid, p_tracking_token uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_service_booking_progress(p_booking_id uuid, p_tracking_token uuid) TO service_role;

REVOKE ALL ON FUNCTION public.get_service_booking_progress_v2(p_booking_id uuid, p_tracking_token uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_service_booking_progress_v2(p_booking_id uuid, p_tracking_token uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.get_service_booking_progress_v2(p_booking_id uuid, p_tracking_token uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_service_booking_progress_v2(p_booking_id uuid, p_tracking_token uuid) TO service_role;

REVOKE ALL ON FUNCTION public.get_service_booking_progress_v3(p_booking_id uuid, p_tracking_token uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_service_booking_progress_v3(p_booking_id uuid, p_tracking_token uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.get_service_booking_progress_v3(p_booking_id uuid, p_tracking_token uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_service_booking_progress_v3(p_booking_id uuid, p_tracking_token uuid) TO service_role;

REVOKE ALL ON FUNCTION public.get_storefront_order_collection_pin(p_order_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_storefront_order_collection_pin(p_order_id uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_storefront_order_collection_pin(p_order_id uuid) TO service_role;

REVOKE ALL ON FUNCTION public.get_storefront_order_progress(p_order_id uuid, p_tracking_token text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_storefront_order_progress(p_order_id uuid, p_tracking_token text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_storefront_order_progress(p_order_id uuid, p_tracking_token text) TO service_role;

REVOKE ALL ON FUNCTION public.hq_publisher_commission_totals() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hq_publisher_commission_totals() TO service_role;

REVOKE ALL ON FUNCTION public.prepare_storefront_order() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.prepare_storefront_order() TO service_role;

REVOKE ALL ON FUNCTION public.read_appointment_pin(p_id uuid, p_token uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_appointment_pin(p_id uuid, p_token uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.read_appointment_pin(p_id uuid, p_token uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.read_appointment_pin(p_id uuid, p_token uuid) TO service_role;

REVOKE ALL ON FUNCTION public.run_publisher_commission_test_1() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.run_publisher_commission_test_1() TO authenticated;
GRANT EXECUTE ON FUNCTION public.run_publisher_commission_test_1() TO service_role;

REVOKE ALL ON FUNCTION public.save_facebook_api_configuration(p_meta_app_id text, p_meta_app_secret text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_facebook_api_configuration(p_meta_app_id text, p_meta_app_secret text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_facebook_api_configuration(p_meta_app_id text, p_meta_app_secret text) TO service_role;

REVOKE ALL ON FUNCTION public.undo_appointment_payment_method(p_booking_id uuid, p_version timestamp with time zone, p_token uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.undo_appointment_payment_method(p_booking_id uuid, p_version timestamp with time zone, p_token uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.undo_appointment_payment_method(p_booking_id uuid, p_version timestamp with time zone, p_token uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.undo_appointment_payment_method(p_booking_id uuid, p_version timestamp with time zone, p_token uuid) TO service_role;

REVOKE ALL ON FUNCTION public.update_storefront_order_status(p_order_id uuid, p_next_status text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_storefront_order_status(p_order_id uuid, p_next_status text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_storefront_order_status(p_order_id uuid, p_next_status text) TO service_role;

REVOKE ALL ON FUNCTION public.verify_appointment_pin(p_id uuid, p_pin text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.verify_appointment_pin(p_id uuid, p_pin text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.verify_appointment_pin(p_id uuid, p_pin text) TO service_role;

REVOKE ALL ON FUNCTION public.verify_storefront_order_collection_pin(p_order_id uuid, p_pin text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.verify_storefront_order_collection_pin(p_order_id uuid, p_pin text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.verify_storefront_order_collection_pin(p_order_id uuid, p_pin text) TO service_role;

REVOKE ALL ON FUNCTION storenest_private.confirm_storefront_order_cash_payment(p_order_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION storenest_private.confirm_storefront_order_cash_payment(p_order_id uuid) TO authenticated;

REVOKE ALL ON FUNCTION storenest_private.create_storefront_order_collection_pin() FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION storenest_private.get_storefront_order_collection_pin(p_order_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION storenest_private.get_storefront_order_collection_pin(p_order_id uuid) TO authenticated;

REVOKE ALL ON FUNCTION storenest_private.update_storefront_order_status(p_order_id uuid, p_next_status text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION storenest_private.update_storefront_order_status(p_order_id uuid, p_next_status text) TO authenticated;

REVOKE ALL ON FUNCTION storenest_private.verify_storefront_order_collection_pin(p_order_id uuid, p_pin text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION storenest_private.verify_storefront_order_collection_pin(p_order_id uuid, p_pin text) TO authenticated;
