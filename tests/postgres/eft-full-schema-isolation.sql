-- Run after the disposable full migration replay and synthetic historical financial fixtures.
begin;
insert into auth.users(id) values ('00000000-0000-4000-8000-000000000101');
insert into public.customer_profiles(user_id,profile_name,place)
values ('00000000-0000-4000-8000-000000000101','Synthetic customer','Local test');
insert into public.business_items(id,business_id,name,item_type,price,is_available) values
 ('aaaaaaaa-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000009102','Synthetic kota','product',35,true);
update public.business_items set approval_status='approved',reviewed_at=now(),reviewed_by='00000000-0000-0000-0000-000000009101',is_available=true,legitimacy_passed=true,safety_passed=true
 where id='aaaaaaaa-0000-4000-8000-000000000001';
insert into storenest_private.eft_receiving_destination(bank_name,account_holder,account_number,branch_code)
 values ('TEST','TEST','TEST ONLY','TEST');
create or replace function public.get_storenest_eft_receiving_account() returns jsonb language sql as
$$ select '{"bank_name":"TEST","account_holder":"TEST","account_number":"TEST ONLY","branch_code":"TEST"}'::jsonb $$;
insert into storenest_private.eft_dev_account_bindings values ('sim-test','fixture-account','TEST','TEST','TEST ONLY','TEST');
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000000101';
set local role authenticated;
select public.open_expected_eft_checkout(
 '[{"business_id":"00000000-0000-0000-0000-000000009102","items":[{"item_id":"aaaaaaaa-0000-4000-8000-000000000001","quantity":1}]}]',
 '0000000000',null)->>'reference' as reference \gset
reset role;

-- Compare every public and private application table, including ledgers and message queues.
create function pg_temp.app_snapshot() returns jsonb language plpgsql as $$
declare t record; rows jsonb; result jsonb := '{}';
begin
  for t in select schemaname,tablename from pg_tables where schemaname in ('public','private','storenest_private')
    and not (schemaname='storenest_private' and (tablename like 'development_eft_%' or tablename like 'eft_dev_%'))
  loop
    execute format('select jsonb_agg(to_jsonb(r) order by to_jsonb(r)) from %I.%I r',t.schemaname,t.tablename) into rows;
    result := result || jsonb_build_object(t.schemaname||'.'||t.tablename,rows);
  end loop;
  return result;
end $$;
create temp table original_state as select pg_temp.app_snapshot() as data;
-- Exercise the database leg independently. The separate HTTP/Chromium suite covers the HMAC boundary.
set local role eft_dev_ingestor;
select public.ingest_dev_eft_event(jsonb_build_object('provider','sim-test','account_id','fixture-account',
  'event_id','local-isolation','transaction_id','local-isolation','reference',:'reference','amount_cents',3500,
  'direction','credit','currency','ZAR','status','settled','metadata','{}'::jsonb,'event_time',clock_timestamp())::text,
  extract(epoch from clock_timestamp())::bigint,repeat('0',64));
reset role;
do $$
begin
  assert (select matching_outcome='matched' from storenest_private.development_eft_matching_history
          where provider='sim-test' and event_id='local-isolation');
  assert pg_temp.app_snapshot() = (select data from original_state);
  assert (select bool_and(status='pending') from storenest_private.expected_eft_payments);
  assert (select bool_and(payment_status='pending' and status='awaiting_payment') from public.storefront_orders where payment_method='eft');
end $$;
rollback;
