-- Disposable CI synthetic historical-data compatibility checks after all six Paystack migrations.
-- Exact previously seeded records must remain unchanged; no backfill, duplicate fee,
-- paid-status mutation or reassignment of existing historical balances.
DO $check$
DECLARE mismatched integer;
BEGIN
 SELECT count(*) INTO mismatched FROM public.storefront_orders o
 JOIN (VALUES
 ('00000000-0000-0000-0000-000000009103'::uuid,'pay_on_collection','paid','completed',100.00::numeric),
 ('00000000-0000-0000-0000-000000009104'::uuid,'pay_on_collection','paid','completed',50.00::numeric),
 ('00000000-0000-0000-0000-000000009105'::uuid,'pay_on_collection','unpaid','completed',200.00::numeric),
 ('00000000-0000-0000-0000-000000009106'::uuid,'card','pending','completed',75.00::numeric)
 ) AS expected(id,payment_method,payment_status,status,subtotal) ON expected.id=o.id
 WHERE (o.payment_method,o.payment_status,o.status,o.subtotal) IS DISTINCT FROM
 (expected.payment_method,expected.payment_status,expected.status,expected.subtotal);
 IF mismatched<>0 OR (SELECT count(*) FROM public.storefront_orders WHERE id::text LIKE '00000000-0000-0000-0000-00000000910%')<>4
 THEN RAISE EXCEPTION 'Historical order changed during Paystack migration'; END IF;
 IF (SELECT count(*) FROM private.platform_fee_obligations WHERE source_order_id='00000000-0000-0000-0000-000000009103')<>1
 OR (SELECT count(*) FROM private.platform_fee_obligations WHERE source_order_id IN
 ('00000000-0000-0000-0000-000000009104','00000000-0000-0000-0000-000000009105','00000000-0000-0000-0000-000000009106'))<>0
 THEN RAISE EXCEPTION 'Historical fee entries duplicated or backfilled'; END IF;
 IF NOT EXISTS(SELECT 1 FROM private.platform_fee_obligations WHERE source_order_id='00000000-0000-0000-0000-000000009103'
 AND platform_fee_amount=5.00 AND amount_collected=0 AND fee_status='outstanding' AND is_test=false)
 THEN RAISE EXCEPTION 'Historical fee balance changed'; END IF;
 IF to_regprocedure('private.record_completed_card_order_financials()') IS NOT NULL
 OR EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='storefront_card_commission_on_confirmation' AND NOT tgisinternal)
 THEN RAISE EXCEPTION 'Legacy card-commission trigger remains enabled'; END IF;
 RAISE NOTICE 'Historical paid cash orders, unlinked fees, unpaid cash and pending card statuses preserved';
END $check$;
