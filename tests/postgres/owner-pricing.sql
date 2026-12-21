\set ON_ERROR_STOP on
\ir storefront-checkout-baseline.sql
alter table public.business_items add column price_range_min numeric, add column price_range_max numeric, add column booking_fee numeric;
\ir ../../supabase/migrations/20261108160500_checkout_fashion_color_size_prices.sql
;
\ir ../../supabase/migrations/20261129193000_attach_storefront_order_price_validation.sql
\ir storefront-checkout-price-validation.sql
\ir ../../supabase/migrations/20261221190000_owner_normal_prices.sql

do $test$
declare
 b uuid := '00000000-0000-4000-8000-000000000701';
 p uuid := '00000000-0000-4000-8000-000000000702';
 v uuid := gen_random_uuid();
 s uuid := gen_random_uuid();
 r public.business_items%rowtype;
 o public.storefront_orders%rowtype;
 x record;
begin
 select * into strict r from public.business_items where id=p;
 assert r.normal_price=10 and r.price=10.50;
 assert (select subtotal=30 from public.storefront_orders where id='00000000-0000-4000-8000-000000000703');
 update public.business_items set normal_price=25 where id=p;
 for i in 1..3 loop
   update public.business_items set normal_price=normal_price,normal_customization_options=normal_customization_options where id=p returning * into r;
   assert r.price=26.25 and r.normal_price=25;
 end loop;
 begin
   update public.business_items set price=0.01 where id=p;
   assert false,'Direct price overwrite accepted';
 exception when raise_exception then assert sqlerrm like 'Edit normal%'; end;
 insert into public.business_items(id,business_id,item_type,name,normal_price,normal_price_range_min,normal_price_range_max,booking_fee)
 values(s,b,'service','Synthetic service',100,100,200,15) returning * into r;
 assert r.price=105 and r.price_range_min=105 and r.price_range_max=210 and r.booking_fee=15;
 update public.business_items set normal_price=0,normal_price_range_min=null,normal_price_range_max=null where id=s returning * into r;
 assert r.price=0 and r.price_range_min is null and r.price_range_max is null;
 assert public.storenest_store_price(0.10)=0.11 and public.storenest_store_price(19.99)=20.99;
 insert into public.business_items(id,business_id,name,normal_price,normal_fashion_color_sets,normal_customization_options)
 values(v,b,'Synthetic variants',50,
 '[{"id":"a","media_urls":["blue"],"name":"Blue","sharedBasePrice":100,"sizes":[{"id":"s","name":"Small","price":null},{"id":"m","name":"Medium","price":50}]},{"id":"b","media_urls":["black"],"name":"Black","price":120,"sharedBasePrice":100,"sizes":[]}]',
 '[{"id":"fashion-size","name":"Size","selection":"single","required":true,"priceMode":"fixed","options":[{"id":"l","name":"L","price":null},{"id":"xl","name":"XL","price":150}]}]');
 update public.business_items set normal_fashion_color_sets=normal_fashion_color_sets where id=v returning * into r;
 assert r.normal_fashion_color_sets#>>'{0,sizes,1,price}'='50';
 assert (r.fashion_color_sets#>>'{0,sizes,1,price}')::numeric=52.50;
 for x in select * from (values
   (p,'{"extras":["cheese"]}'::jsonb,31.25,'card'),
   (p,'{}',26.25,'pay_on_collection'),
   (v,'{"fashion-color":["a"],"fashion-size":["s"]}',105,'card'),
   (v,'{"fashion-color":["a"],"fashion-size":["m"]}',52.50,'pay_on_collection'),
   (v,'{"fashion-color":["b"],"fashion-size":["l"]}',126,'card'),
   (v,'{"fashion-color":["b"],"fashion-size":["xl"]}',157.50,'card')
 ) as cases(item,choices,expected,method) loop
   insert into public.storefront_orders(business_id,payment_method,subtotal,items)
   values(b,x.method,0.01,jsonb_build_array(jsonb_build_object('item_id',x.item,'selection',x.choices,'quantity',2,'unit_price',0.01)))
   returning * into o;
   assert o.subtotal=x.expected*2 and (o.items->0->>'unit_price')::numeric=x.expected, format('Mismatch %s %s',x,o);
 end loop;
 raise notice 'PASS catalogue backfill, edits, ranges, variants, original orders, six checkout cases';
end $test$;

update public.business_items set normal_price=100,normal_price_range_min=100,normal_price_range_max=200 where name='Synthetic service';
\copy (select jsonb_agg(t) from (select name,price,price_range_min,price_range_max,fashion_color_sets,customization_options from public.business_items) t) to '/tmp/owner-price-fixture.json'
