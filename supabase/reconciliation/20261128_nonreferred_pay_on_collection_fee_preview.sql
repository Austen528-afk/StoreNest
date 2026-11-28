-- READ-ONLY PREVIEW ONLY. This query stages the missing historical obligations
-- for review; it does not insert, update, collect, or otherwise charge records.
-- The previously observed production aggregate was 17 eligible orders. Re-run
-- this preview and compare the candidate set before any separately approved
-- historical correction is designed.

BEGIN TRANSACTION READ ONLY;

SELECT
  order_row.id AS order_id,
  order_row.business_id,
  business_row.owner_id AS business_owner_user_id,
  order_row.created_at AS order_completed_at,
  order_row.subtotal AS completed_order_subtotal,
  pg_catalog.round(order_row.subtotal * 0.0500, 2) AS proposed_storenest_fee,
  COALESCE(existing_fee.amount_collected, 0) AS previously_recorded_amount,
  CASE
    WHEN existing_fee.id IS NULL THEN 'missing_fee_obligation'
    ELSE 'existing_obligation_requires_review'
  END AS reconciliation_status
FROM public.storefront_orders AS order_row
JOIN public.businesses AS business_row ON business_row.id = order_row.business_id
LEFT JOIN public.business_owner_profiles AS owner_profile ON owner_profile.user_id = business_row.owner_id
LEFT JOIN private.platform_fee_obligations AS existing_fee ON existing_fee.source_order_id = order_row.id
WHERE order_row.payment_method = 'pay_on_collection'
  AND order_row.payment_status = 'paid'
  AND order_row.status = 'completed'
  AND owner_profile.referred_by_publisher_id IS NULL
  AND (existing_fee.id IS NULL OR existing_fee.platform_fee_rate <> 0.0500
       OR existing_fee.platform_fee_amount <> pg_catalog.round(order_row.subtotal * 0.0500, 2))
ORDER BY order_row.created_at, order_row.id;

SELECT
  pg_catalog.count(*) FILTER (WHERE existing_fee.id IS NULL) AS missing_obligation_count,
  COALESCE(pg_catalog.sum(pg_catalog.round(order_row.subtotal * 0.0500, 2))
    FILTER (WHERE existing_fee.id IS NULL), 0) AS proposed_missing_fee_total
FROM public.storefront_orders AS order_row
JOIN public.businesses AS business_row ON business_row.id = order_row.business_id
LEFT JOIN public.business_owner_profiles AS owner_profile ON owner_profile.user_id = business_row.owner_id
LEFT JOIN private.platform_fee_obligations AS existing_fee ON existing_fee.source_order_id = order_row.id
WHERE order_row.payment_method = 'pay_on_collection'
  AND order_row.payment_status = 'paid'
  AND order_row.status = 'completed'
  AND owner_profile.referred_by_publisher_id IS NULL
  AND existing_fee.id IS NULL;

COMMIT;
