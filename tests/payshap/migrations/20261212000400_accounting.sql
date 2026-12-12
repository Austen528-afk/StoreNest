-- Receipt accounting only. Never deploy this migration.
begin;
do $$
begin
  if current_database()<>'payshap_synthetic' or current_setting('listen_addresses')<>'127.0.0.1'
    or current_setting('storenest.fixture',true) is distinct from 'payshap_v1'
    or current_setting('storenest.matching',true) is distinct from 'enabled'
    or current_setting('storenest.accounting',true) is distinct from 'enabled' then
    raise exception 'isolated accounting fixture required';
  end if;
end $$;
create role ps_books nologin;
grant usage on schema payshap_test to ps_books;

-- Observe association drift without deciding which point in time earns a commission.
create table payshap_test.contexts(
  attempt_id uuid primary key references payshap_test.attempts,
  business_id uuid not null references public.businesses,
  merchant uuid not null references public.business_owner_profiles,
  referral uuid references public.publisher_profiles,
  publisher_status text,
  observed_at timestamptz not null default clock_timestamp()
);
create function payshap_test.snapshot_context() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into payshap_test.contexts(attempt_id,business_id,merchant,referral,publisher_status)
    select new.id,b.id,b.owner_id,p.id,p.status from public.storefront_orders o
    join public.businesses b on b.id=o.business_id
    join public.business_owner_profiles m on m.user_id=b.owner_id
    left join public.publisher_profiles p on p.id=m.referred_by_publisher_id
    where o.id=new.order_id;
  return new;
end $$;
create trigger observe_context after insert on payshap_test.attempts
  for each row execute function payshap_test.snapshot_context();

create table payshap_test.receipts(
  id uuid primary key default gen_random_uuid(),
  confirmation uuid not null unique references payshap_test.confirmations,
  provider text not null check(provider='fixture-a'),
  transaction_id uuid not null, unique(provider,transaction_id),
  order_id uuid not null unique references public.storefront_orders,
  attempt_id uuid not null unique references payshap_test.contexts,
  reference text not null unique references payshap_test.attempts(reference),
  destination_id uuid not null, destination_version int not null,
  foreign key(destination_id,destination_version) references payshap_test.destinations,
  gross bigint not null check(gross between 1 and 999999999999),
  currency text not null default 'ZAR' check(currency='ZAR'),
  environment text not null default 'test' check(environment='test'),
  policy text not null default 'receipt-only-v1' check(policy='receipt-only-v1'),
  status text not null default 'suspense' check(status='suspense'),
  posted_at timestamptz not null default clock_timestamp()
);
create table payshap_test.journal(
  posting uuid not null references payshap_test.receipts,
  account text not null check(account in ('synthetic_bank','unallocated_liability')),
  cents bigint not null check(cents between 1 and 999999999999),
  side text generated always as (case when account='synthetic_bank' then 'debit' else 'credit' end) stored,
  primary key(posting,account)
);
create function payshap_test.ensure_balanced() returns trigger language plpgsql
security definer set search_path='' as $$
begin
  if (select count(*) from payshap_test.journal where posting=new.id and cents=new.gross)<>2 then
    raise exception 'unbalanced receipt';
  end if;
  return null;
end $$;
create constraint trigger balanced after insert on payshap_test.receipts
  deferrable initially deferred for each row execute function payshap_test.ensure_balanced();

do $$
declare t text;
begin
  foreach t in array array['contexts','receipts','journal'] loop
    execute format('alter table payshap_test.%I enable row level security',t);
    execute format('revoke all on payshap_test.%I from public,anon,authenticated,service_role,ps_books,ps_backend,ps_detector',t);
    execute format('create trigger immutable before update or delete or truncate on payshap_test.%I
      for each statement execute function payshap_test.block_evidence_change()',t);
  end loop;
end $$;

-- Recheck under READ COMMITTED. Share locks fence concurrent incoming evidence until
-- commit. Other receipt workers can still run together. Keep these transactions short.
create function payshap_test.book(k uuid) returns uuid language plpgsql security definer set search_path='' as $$
declare
  c payshap_test.confirmations;
  a payshap_test.attempts;
  o public.storefront_orders;
  x payshap_test.contexts;
  result uuid;
begin
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'fresh snapshot required'; end if;
  select * into c from payshap_test.confirmations where id=k;
  if not found then return null; end if;
  perform pg_advisory_xact_lock(4201,hashtext(c.provider||':'||c.transaction_id::text));
  select * into strict o from public.storefront_orders where id=c.order_id for update;
  select * into strict a from payshap_test.attempts where id=c.attempt_id for update;
  select * into x from payshap_test.contexts where attempt_id=a.id;
  if not found or x.business_id<>o.business_id or a.order_id<>o.id or o.payment_method<>'payshap'
    or a.environment<>'test' or a.owner_id is distinct from o.customer_user_id or o.status<>'new'
    or o.payment_status<>'unpaid' or o.subtotal*100<>a.amount_cents
    or a.order_version<>(extract(epoch from o.updated_at)*1000000)::bigint then return null; end if;
  perform from public.businesses b join public.business_owner_profiles m on m.user_id=b.owner_id
    where b.id=x.business_id and b.owner_id=x.merchant and m.referred_by_publisher_id is not distinct from x.referral for share;
  if not found then return null; end if;
  if x.referral is not null then
    perform from public.publisher_profiles where id=x.referral and status=x.publisher_status for share;
    if not found then return null; end if;
  end if;
  perform from payshap_test.destinations where (id,version)=(a.destination_id,a.destination_version) and approved for share;
  if not found then return null; end if;
  lock table payshap_test.inbox,payshap_test.deliveries in share mode;
  -- Check the one locked attempt, avoiding a scan of all historical confirmations.
  -- Approved destination is locked above, matching the Step 6 handoff predicate.
  if a.status<>'matched' or payshap_test.payment_view(a) is distinct from 'verified'
    or not exists(select from payshap_test.inbox i join payshap_test.decisions d using(receipt_id)
      where i.receipt_id=c.receipt_id and payshap_test.authoritative(i) and d.reason='matched'
      and (d.attempt_id,i.provider,i.transaction_id,i.amount_cents,i.reference,i.currency,i.destination_id,i.destination_version)
         =(a.id,c.provider,c.transaction_id,a.amount_cents,a.reference,a.currency,a.destination_id,a.destination_version))
    then return null; end if;
  select id into result from payshap_test.receipts where confirmation=k;
  if found then return result; end if;
  insert into payshap_test.receipts(confirmation,provider,transaction_id,order_id,attempt_id,reference,
    destination_id,destination_version,gross)
    values(k,c.provider,c.transaction_id,o.id,a.id,a.reference,a.destination_id,a.destination_version,a.amount_cents)
    returning id into result;
  insert into payshap_test.journal(posting,account,cents)
    values(result,'synthetic_bank',a.amount_cents),(result,'unallocated_liability',a.amount_cents);
  return result;
end $$;
-- Review derives from immutable Step 6 exceptions, including subsequent reversals.
create function payshap_test.receipt_review() returns table(posting uuid,reason text,evidence uuid,observed timestamptz)
language sql stable security definer set search_path='' as $$
  select r.id,q.reason,q.receipt,q.recorded from payshap_test.receipts r
  join payshap_test.review_queue() q on q.attempt=r.attempt_id
$$;
revoke all on function payshap_test.snapshot_context(),payshap_test.ensure_balanced(),
  payshap_test.book(uuid),payshap_test.receipt_review() from public,anon,authenticated,service_role;
grant execute on function payshap_test.book(uuid) to ps_books;
grant execute on function payshap_test.receipt_review() to ps_reviewer;
create function payshap_test.unbooked() returns setof uuid
language sql stable security definer set search_path='' as $$
  select a.confirmation from payshap_test.ready_for_accounting() a
  where not exists(select from payshap_test.receipts r where r.confirmation=a.confirmation)
  order by a.confirmation
$$;
revoke all on function payshap_test.unbooked() from public,anon,authenticated,service_role;
grant execute on function payshap_test.unbooked() to ps_books;
commit;
