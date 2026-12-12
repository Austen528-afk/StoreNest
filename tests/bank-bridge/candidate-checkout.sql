-- Run after the disposable full migration replay and synthetic historical financial fixtures.
begin;
\ir ../postgres/primary-schema-approval-control-fixture.sql
insert into auth.users(id) values ('00000000-0000-4000-8000-000000000101');
insert into public.customer_profiles(user_id,profile_name,place)
values ('00000000-0000-4000-8000-000000000101','Synthetic customer','Local test');
insert into auth.users(id) values ('00000000-0000-4000-8000-000000000102');
insert into public.business_owner_profiles(user_id,full_name) values ('00000000-0000-4000-8000-000000000102','Synthetic owner two');
insert into public.businesses(id,owner_id,name,slug,is_published) values
 ('00000000-0000-4000-8000-000000000103','00000000-0000-4000-8000-000000000102','Synthetic second store','candidate-fixture-103',true);
insert into public.business_items(id,business_id,name,item_type,price,is_available) values
 ('aaaaaaaa-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000009102','Synthetic kota','product',20,true),
 ('aaaaaaaa-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000103','Synthetic chips','product',15,true);
update public.business_items set approval_status='approved',reviewed_at=now(),reviewed_by='00000000-0000-0000-0000-000000009101',is_available=true,legitimacy_passed=true,safety_passed=true
 where id in ('aaaaaaaa-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000002');
insert into storenest_private.eft_receiving_destination(bank_name,account_holder,account_number,branch_code)
 values ('TEST','TEST','TEST ONLY','TEST');
create or replace function public.get_storenest_eft_receiving_account() returns jsonb language sql as
$$ select '{"bank_name":"TEST","account_holder":"TEST","account_number":"TEST ONLY","branch_code":"TEST"}'::jsonb $$;
insert into storenest_private.eft_dev_account_bindings values ('sim-test','fixture-account','TEST','TEST','TEST ONLY','TEST');
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000000101';
set local role authenticated;
select public.open_expected_eft_checkout(
 '[{"business_id":"00000000-0000-0000-0000-000000009102","items":[{"item_id":"aaaaaaaa-0000-4000-8000-000000000001","quantity":1}]},{"business_id":"00000000-0000-4000-8000-000000000103","items":[{"item_id":"aaaaaaaa-0000-4000-8000-000000000002","quantity":1}]}]',
 '0000000000',null)->>'reference' as reference \gset
reset role;
commit;

