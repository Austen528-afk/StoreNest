set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
do $$
declare
  a jsonb := test_group('aaaaaaaa-0000-4000-8000-000000000001');
  b jsonb := test_group('bbbbbbbb-0000-4000-8000-000000000002');
  receipt jsonb;
  changed jsonb;
  before_count integer;
begin
  begin
    perform test_checkout(jsonb_build_array(a));
    raise exception 'inactive destination accepted' using errcode='XX000';
  exception when raise_exception then assert sqlerrm like '%account unavailable%'; end;
  assert not exists(select from public.storefront_orders);
  insert into storenest_private.eft_receiving_destination(bank_name,account_holder,account_number,branch_code)
    values ('TEST','TEST','TEST ONLY','TEST');
  receipt := test_checkout(jsonb_build_array(b,a));
  assert receipt->>'amount_cents'='5000' and receipt->>'currency'='ZAR' and receipt->>'status'='pending';
  assert jsonb_array_length(receipt->'order_ids')=2 and receipt->>'reference' ~ '^SN[A-F0-9]{14}$';
  assert (receipt->>'expires_at')::timestamptz > now();
  assert (test_checkout(jsonb_build_array(a,b))->>'reference') = receipt->>'reference';
  assert (select count(*)=2 from public.storefront_orders where customer_user_id=auth.uid() and status='awaiting_payment' and payment_status='pending');
  changed := test_checkout(jsonb_build_array(a));
  assert changed->>'amount_cents'='3500' and changed->>'reference' <> receipt->>'reference';
  select count(*) into before_count from public.storefront_orders;
  begin
    perform test_checkout(jsonb_build_array(a,jsonb_set(b,'{items,0,quantity}','0')));
    raise exception 'bad quantity accepted' using errcode='XX000';
  exception when raise_exception then null; end;
  begin
    perform test_checkout(jsonb_build_array(a,jsonb_set(b,'{items,0,item_id}', a->'business_id')));
    raise exception 'foreign item accepted' using errcode='XX000';
  exception when raise_exception then assert sqlerrm like 'An item%'; end;
  begin
    perform test_checkout(jsonb_build_array(jsonb_set(a,'{items,0,price}','1')));
    raise exception 'price override accepted' using errcode='XX000';
  exception when raise_exception then null; end;
  assert (select count(*)=before_count from public.storefront_orders);
  assert (select count(*)=2 from storenest_private.expected_eft_payments);
  begin
    update public.storefront_orders set status='preparing';
    raise exception 'preparation allowed' using errcode='XX000';
  exception when raise_exception then null; end;
  begin
    update public.storefront_orders set payment_status='paid';
    raise exception 'payment confirmation allowed' using errcode='XX000';
  exception when raise_exception then null; end;
  update storenest_private.eft_receiving_destination set account_number='WRONG';
  begin
    perform test_checkout(jsonb_build_array(a));
    raise exception 'unverified destination accepted' using errcode='XX000';
  exception when raise_exception then assert sqlerrm like '%account unavailable%'; end;
  update storenest_private.eft_receiving_destination set account_number='TEST ONLY';
end $$;
set role anon;
do $$ begin
  begin perform test_checkout('[]'); raise exception 'anonymous execution' using errcode='XX000';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
set role authenticated;
do $$ begin
  begin perform reference from storenest_private.expected_eft_payments;
    raise exception 'direct read allowed' using errcode='XX000';
  exception when insufficient_privilege then null; end;
  begin update storenest_private.expected_eft_payments set reference='chosen';
    raise exception 'direct write allowed' using errcode='XX000';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
-- An authenticated customer cannot attach an arbitrary order or bypass the RPC.
grant select on public.businesses, public.business_items to authenticated;
set role authenticated;
do $$ begin
  begin
    insert into public.storefront_orders(business_id,items,payment_method)
      select id,test_group(id)->'items','eft' from public.businesses limit 1;
    raise exception 'direct EFT insert allowed' using errcode='XX000';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002', true);
  assert not exists(select from public.storefront_orders);
end $$;
reset role;
-- The same preparation trigger still prices cash and card orders normally.
insert into public.storefront_orders(business_id,items,payment_method)
 select id,test_group(id)->'items',method from public.businesses cross join (values ('card'),('pay_on_collection')) m(method);
do $$ begin
  assert (select count(*)=2 from public.storefront_orders where payment_method='card' and status='new' and payment_status='pending');
  assert (select count(*)=2 from public.storefront_orders where payment_method='pay_on_collection' and status='new' and payment_status='unpaid');
end $$;
