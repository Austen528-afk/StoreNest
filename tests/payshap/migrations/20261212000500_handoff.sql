-- Optional disposable consumer. No production migration, public RPC or payment release.
begin;
do $$
begin
  if current_database()<>'payshap_synthetic' or current_setting('listen_addresses')<>'127.0.0.1'
    or current_setting('storenest.fixture',true) is distinct from 'payshap_v1'
    or current_setting('storenest.accounting',true) is distinct from 'enabled'
    or current_setting('storenest.handoff',true) is distinct from 'enabled' then
    raise exception 'isolated handoff required';
  end if;
end $$;
create role sn_consumer nologin;
create schema accounting_stub;
revoke all on schema accounting_stub from public,anon,authenticated,service_role;
grant usage on schema accounting_stub to sn_consumer;
alter default privileges in schema accounting_stub revoke execute on functions from public;

-- Generic verified receipt envelope. Source-specific eligibility stays in the adapter.
create table accounting_stub.incoming(
  receipt uuid primary key,
  environment text not null check(environment='test'),
  method text not null check(method<>''),
  provider text not null,
  transaction_id uuid not null,
  confirmation uuid not null unique,
  order_id uuid not null unique references public.storefront_orders,
  business_id uuid not null references public.businesses,
  amount_cents bigint not null check(amount_cents>0),
  currency text not null check(currency='ZAR'),
  submitted_at timestamptz not null default clock_timestamp(),
  unique(environment,method,provider,transaction_id)
);
create table accounting_stub.acknowledgements(
  receipt uuid primary key references accounting_stub.incoming,
  acknowledgement uuid not null unique default gen_random_uuid(),
  outcome text not null default 'received_in_suspense' check(outcome='received_in_suspense'),
  accepted_at timestamptz not null default clock_timestamp()
);
alter table accounting_stub.incoming enable row level security;
alter table accounting_stub.acknowledgements enable row level security;
revoke all on all tables in schema accounting_stub from public,anon,authenticated,service_role,sn_consumer,ps_books;
create trigger immutable before update or delete or truncate on accounting_stub.incoming
  for each statement execute function payshap_test.block_evidence_change();
create trigger immutable before update or delete or truncate on accounting_stub.acknowledgements
  for each statement execute function payshap_test.block_evidence_change();

-- Discover booked receipts even if the worker died between booking and dispatch.
-- Re-run book() under its full locks for each transition. Never trust caller payloads.
create function payshap_test.awaiting_dispatch() returns setof uuid
language sql stable security definer set search_path='' as $$
  select r.id from payshap_test.receipts r join payshap_test.ready_for_accounting() v using(confirmation)
  where not exists(select from accounting_stub.incoming i where i.receipt=r.id)
  order by r.posted_at
$$;
create function payshap_test.dispatch(k uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare r payshap_test.receipts;
begin
  select * into r from payshap_test.receipts where id=k;
  if not found or payshap_test.book(r.confirmation) is distinct from k then return null; end if;
  insert into accounting_stub.incoming(receipt,environment,method,provider,transaction_id,
    confirmation,order_id,business_id,amount_cents,currency)
    select r.id,r.environment,a.method,r.provider,r.transaction_id,r.confirmation,
      r.order_id,x.business_id,r.gross,r.currency from payshap_test.attempts a
      join payshap_test.contexts x on x.attempt_id=a.id where a.id=r.attempt_id
    on conflict(receipt) do nothing;
  return k;
end $$;
revoke all on function payshap_test.dispatch(uuid),payshap_test.awaiting_dispatch()
  from public,anon,authenticated,service_role,sn_consumer;
grant execute on function payshap_test.dispatch(uuid),payshap_test.awaiting_dispatch() to ps_books;

-- The source adapter validates the envelope for the isolated consumer.
-- Re-read trusted records after acquiring the original transaction and evidence locks.
create function accounting_stub.eligible(i accounting_stub.incoming) returns boolean
language plpgsql set search_path='' as $$
begin
  if i.method<>'payshap' or payshap_test.book(i.confirmation) is distinct from i.receipt then return false; end if;
  return exists(select from payshap_test.receipts r join payshap_test.contexts x using(attempt_id)
    where (r.id,r.confirmation,r.environment,r.provider,r.transaction_id,r.order_id,x.business_id,r.gross,r.currency)
         =(i.receipt,i.confirmation,i.environment,i.provider,i.transaction_id,i.order_id,i.business_id,i.amount_cents,i.currency));
end $$;
create function accounting_stub.pending() returns setof uuid
language sql stable security definer set search_path='' as $$
  -- Exclude disputed and unprocessed evidence from retry discovery. The same
  -- eligibility is checked again under locks in accept() before acknowledgement.
  select i.receipt from accounting_stub.incoming i
  join payshap_test.ready_for_accounting() v using(confirmation)
  where not exists(
    select from accounting_stub.acknowledgements a where a.receipt=i.receipt) order by submitted_at
$$;
create function accounting_stub.accept(k uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare i accounting_stub.incoming; result uuid;
begin
  select * into i from accounting_stub.incoming where receipt=k;
  if not found or accounting_stub.eligible(i) is not true then return null; end if;
  insert into accounting_stub.acknowledgements(receipt) values(k) on conflict(receipt) do nothing;
  select acknowledgement into strict result from accounting_stub.acknowledgements where receipt=k;
  return result;
end $$;
revoke all on function accounting_stub.pending(),accounting_stub.accept(uuid),
  accounting_stub.eligible(accounting_stub.incoming) from public,anon,authenticated,service_role,ps_books;
grant execute on function accounting_stub.pending(),accounting_stub.accept(uuid) to sn_consumer;
commit;
