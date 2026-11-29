-- The synthetic compatibility baseline omitted the public PostgREST wrapper
-- used by the existing Owner dashboard. Keep cash confirmation server-side.
CREATE OR REPLACE FUNCTION public.confirm_storefront_order_cash_payment(p_order_id uuid)
RETURNS TABLE (confirmed boolean, order_id uuid, payment_status text, updated_at timestamptz)
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT * FROM storenest_private.confirm_storefront_order_cash_payment(p_order_id);
$function$;

REVOKE ALL ON FUNCTION public.confirm_storefront_order_cash_payment(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_storefront_order_cash_payment(uuid) TO authenticated;
