-- Disposable CI-only synthetic history. Seed AFTER existing StoreNest migrations
-- but BEFORE Paystack migrations, so old cash and pending card states are covered.
-- No Primary or DEMO S records, customers, secrets or payment operations.
INSERT INTO auth.users(id) VALUES ('00000000-0000-0000-0000-000000009101')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.business_owner_profiles(user_id,full_name) VALUES ('00000000-0000-0000-0000-000000009101','Synthetic business owner') ON CONFLICT (user_id) DO NOTHING;
INSERT INTO public.businesses(id,owner_id,name,slug,is_published)
VALUES ('00000000-0000-0000-0000-000000009102','00000000-0000-0000-0000-000000009101','Synthetic history business','synthetic-historical-9102',true);
ALTER TABLE public.storefront_orders DISABLE TRIGGER USER;
INSERT INTO public.storefront_orders(id,business_id,customer_name,contact_phone,payment_method,payment_status,status,items,subtotal)
VALUES
('00000000-0000-0000-0000-000000009103','00000000-0000-0000-0000-000000009102','Synthetic customer','+27000000000','pay_on_collection','paid','completed','[]',100.00),
('00000000-0000-0000-0000-000000009104','00000000-0000-0000-0000-000000009102','Synthetic customer','+27000000000','pay_on_collection','paid','completed','[]',50.00),
('00000000-0000-0000-0000-000000009105','00000000-0000-0000-0000-000000009102','Synthetic customer','+27000000000','pay_on_collection','unpaid','completed','[]',200.00),
('00000000-0000-0000-0000-000000009106','00000000-0000-0000-0000-000000009102','Synthetic customer','+27000000000','card','pending','completed','[]',75.00);
ALTER TABLE public.storefront_orders ENABLE TRIGGER USER;
INSERT INTO private.platform_fee_obligations(source_order_id,business_owner_user_id,business_id,business_name_snapshot,order_amount,platform_fee_rate,platform_fee_amount,amount_collected,fee_status,is_test)
VALUES('00000000-0000-0000-0000-000000009103','00000000-0000-0000-0000-000000009101','00000000-0000-0000-0000-000000009102','Synthetic history business',100.00,0.05,5.00,0,'outstanding',false);
DO $check$
BEGIN
 IF (SELECT count(*) FROM public.storefront_orders WHERE id::text LIKE '00000000-0000-0000-0000-00000000910%')<>4 THEN RAISE EXCEPTION 'historical order fixture incomplete'; END IF;
 IF (SELECT count(*) FROM private.platform_fee_obligations WHERE source_order_id='00000000-0000-0000-0000-000000009103')<>1 THEN RAISE EXCEPTION 'historical fee fixture incomplete'; END IF;
END $check$;
