-- Fresh disposable database only. Real pricing and customer ownership triggers.
create role anon;
create role authenticated;
create schema auth;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as
$$ select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),
  nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;
grant usage on schema auth to authenticated, anon;
\ir storefront-checkout-baseline.sql
alter table public.businesses add column name text default 'Test store';
alter table public.storefront_orders enable row level security;
\ir ../../supabase/migrations/20261105150236_customer_profiles_and_order_access.sql
\ir ../../supabase/migrations/20261108160500_checkout_fashion_color_size_prices.sql
\ir ../../supabase/migrations/20261129193000_attach_storefront_order_price_validation.sql
\ir ../../supabase/migrations/20261210120000_expected_eft_checkout.sql

insert into auth.users select ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid from generate_series(1,12) i;
insert into public.customer_profiles(user_id,profile_name,place) select id,'Test Customer','Test Place' from auth.users;
insert into public.businesses(id) values ('aaaaaaaa-0000-4000-8000-000000000001'),('bbbbbbbb-0000-4000-8000-000000000002');
insert into public.business_items(id,business_id,name,price)
  select id,id,'Test product',case when id::text like 'aaaa%' then 35 else 15 end from public.businesses;
create function public.get_storenest_eft_receiving_account() returns jsonb language sql as $$
  select '{"bank_name":"TEST","account_number":"TEST ONLY","branch_code":"TEST","account_holder":"TEST"}'::jsonb
$$;
create function test_group(store_id uuid, quantity integer default 1) returns jsonb language sql as $$
  select jsonb_build_object('business_id',store_id,'items',jsonb_build_array(jsonb_build_object('item_id',store_id,'quantity',quantity)))
$$;
create function test_checkout(groups jsonb) returns jsonb language sql as $$
  select public.open_expected_eft_checkout(groups,'0000000000',null)
$$;
