-- Preserve Pay on Collection behavior while resolving the RETURNS TABLE
-- updated_at output name collision with storefront_orders.updated_at.
CREATE OR REPLACE FUNCTION storenest_private.confirm_storefront_order_cash_payment(p_order_id uuid)
RETURNS TABLE(confirmed boolean, order_id uuid, payment_status text, updated_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
#variable_conflict use_column
DECLARE
  v_owner_id uuid;
  v_status text;
  v_payment_method text;
  v_payment_status text;
  v_updated_at timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in as the business owner to confirm cash received.' USING errcode = '42501';
  END IF;

  SELECT business_row.owner_id, order_row.status, order_row.payment_method,
         order_row.payment_status, order_row.updated_at
    INTO v_owner_id, v_status, v_payment_method, v_payment_status, v_updated_at
  FROM public.storefront_orders AS order_row
  JOIN public.businesses AS business_row ON business_row.id = order_row.business_id
  WHERE order_row.id = p_order_id
  FOR UPDATE OF order_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.' USING errcode = 'P0002';
  END IF;

  IF auth.uid() IS DISTINCT FROM v_owner_id THEN
    RAISE EXCEPTION 'Only this store owner can confirm cash received.' USING errcode = '42501';
  END IF;

  IF v_payment_method IS DISTINCT FROM 'pay_on_collection' THEN
    RAISE EXCEPTION 'Cash receipt confirmation is only available for Pay on collection orders.' USING errcode = '22023';
  END IF;

  IF v_status IS DISTINCT FROM 'completed' THEN
    RAISE EXCEPTION 'The collection PIN must be verified before cash payment is confirmed.' USING errcode = '22023';
  END IF;

  IF v_payment_status = 'paid' THEN
    RETURN QUERY SELECT true, p_order_id, 'paid'::text, v_updated_at;
    RETURN;
  END IF;

  IF v_payment_status IS DISTINCT FROM 'unpaid' THEN
    RAISE EXCEPTION 'Only an unpaid cash order can be marked paid.' USING errcode = '22023';
  END IF;

  UPDATE public.storefront_orders AS order_row
     SET payment_status = 'paid', updated_at = pg_catalog.now()
   WHERE order_row.id = p_order_id
   RETURNING order_row.updated_at INTO v_updated_at;

  PERFORM private.record_storefront_order_publisher_commission(p_order_id);

  RETURN QUERY SELECT true, p_order_id, 'paid'::text, v_updated_at;
END;
$function$;
