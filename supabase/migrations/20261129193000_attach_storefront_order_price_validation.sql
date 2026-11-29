-- Ensure the existing server-side order preparation function is invoked for
-- direct storefront inserts. The function recomputes price and line snapshots
-- from business_items; browser-supplied subtotals are not trusted.
--
-- Some production histories may already attach this function under another
-- trigger name. Detect that case and avoid invoking it twice. If this name is
-- already used by a different trigger function, stop for manual reconciliation.
DO $migration$
DECLARE
  v_orders_oid oid := 'public.storefront_orders'::regclass;
  v_prepare_oid oid := pg_catalog.to_regprocedure('public.prepare_storefront_order()')::oid;
BEGIN
  IF v_prepare_oid IS NULL THEN
    RAISE EXCEPTION 'public.prepare_storefront_order() is unavailable; verify the checkout migration baseline.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger AS trigger_row
    WHERE trigger_row.tgrelid = v_orders_oid
      AND NOT trigger_row.tgisinternal
      AND trigger_row.tgfoid = v_prepare_oid
  ) THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger AS trigger_row
    WHERE trigger_row.tgrelid = v_orders_oid
      AND trigger_row.tgname = 'storefront_order_price_validation'
      AND NOT trigger_row.tgisinternal
  ) THEN
    RAISE EXCEPTION 'Trigger storefront_order_price_validation exists but is not attached to public.prepare_storefront_order().';
  END IF;

  EXECUTE 'CREATE TRIGGER storefront_order_price_validation
    BEFORE INSERT ON public.storefront_orders
    FOR EACH ROW EXECUTE FUNCTION public.prepare_storefront_order()';
END;
$migration$;
