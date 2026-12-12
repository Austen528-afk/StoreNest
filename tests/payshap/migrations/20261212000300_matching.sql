-- Disposable matching mode only. Steps 3 and 4 remain independently runnable.
begin;
do $$
begin
  if current_database()<>'payshap_synthetic' or current_setting('listen_addresses')<>'127.0.0.1'
    or current_setting('storenest.fixture',true) is distinct from 'payshap_v1'
    or current_setting('storenest.matching',true) is distinct from 'enabled' then
    raise exception 'test matching mode required';
  end if;
end $$;
create role ps_detector nologin;
create role ps_reviewer nologin;
create role ps_handoff nologin;
grant usage on schema payshap_test to ps_detector,ps_reviewer,ps_handoff;

create table payshap_test.jobs(
  receipt_id uuid primary key references payshap_test.inbox,
  detected_at timestamptz not null default clock_timestamp(),
  retries smallint not null default 0 check(retries between 0 and 3),
  next_try timestamptz not null default clock_timestamp(),
  last_error text, finished_at timestamptz
);
create index ps_work on payshap_test.jobs(next_try,detected_at) where finished_at is null;
create table payshap_test.confirmations(
  id uuid primary key default gen_random_uuid(),
  receipt_id uuid unique not null references payshap_test.jobs,
  provider text not null, transaction_id uuid not null, unique(provider,transaction_id),
  attempt_id uuid unique not null references payshap_test.attempts,
  order_id uuid unique not null references public.storefront_orders,
  verified_at timestamptz not null default clock_timestamp()
);
create table payshap_test.decisions(
  receipt_id uuid primary key references payshap_test.jobs,
  attempt_id uuid references payshap_test.attempts,
  reason text not null,
  review boolean not null,
  decided_at timestamptz not null default clock_timestamp()
);
create index ps_decision_attempt on payshap_test.decisions(attempt_id);
create index ps_review on payshap_test.decisions(decided_at) where review;
create index ps_reference_events on payshap_test.inbox(reference);
create trigger ps_fixed_decision before update or delete or truncate on payshap_test.decisions
  for each statement execute function payshap_test.block_evidence_change();
create trigger ps_fixed_confirmation before update or delete or truncate on payshap_test.confirmations
  for each statement execute function payshap_test.block_evidence_change();
alter table payshap_test.jobs enable row level security;
alter table payshap_test.confirmations enable row level security;
alter table payshap_test.decisions enable row level security;
revoke all on payshap_test.jobs,payshap_test.confirmations,payshap_test.decisions
  from public,anon,authenticated,service_role,ps_backend,ps_ingest,ps_detector,ps_reviewer,ps_handoff;

alter table payshap_test.attempts drop constraint attempts_status_check,
  add check(status in ('pending','expired','cancelled','failed','matched'));
create unique index ps_one_open_or_matched on payshap_test.attempts(order_id)
  where status in ('pending','matched');

-- A claim and its state transition share one transaction. Preserve the Step 3
-- immutability rules and let the database clock settle expiry races.
create or replace function payshap_test.guard_attempt() returns trigger language plpgsql
set search_path='' as $$
begin
  if tg_op='INSERT' then
    if new.status<>'pending' then raise exception 'initial state'; end if;
    return new;
  end if;
  if tg_op='DELETE' or old.status<>'pending' or new.status not in ('expired','cancelled','failed','matched')
    or (to_jsonb(old)-array['status','updated_at','cancelled_at']) <>
       (to_jsonb(new)-array['status','updated_at','cancelled_at']) then
    raise exception 'immutable attempt';
  end if;
  new.updated_at:=clock_timestamp();
  if new.expires_at<=new.updated_at then new.status:='expired'; end if;
  new.cancelled_at:=case when new.status='cancelled' then new.updated_at end;
  return new;
end $$;
create function payshap_test.guard_confirmed_order() returns trigger language plpgsql
security definer set search_path='' as $$
begin
  if exists(select from payshap_test.confirmations where order_id=old.id) then
    raise exception 'test order already verified';
  end if;
  return new;
end $$;
create trigger ps_guard_order before update on public.storefront_orders
  for each row execute function payshap_test.guard_confirmed_order();

-- Only this test issuer and provider have an explicit finality policy.
create function payshap_test.authoritative(e payshap_test.inbox) returns boolean
language sql stable set search_path='' as $$
  select e.environment='test' and e.provider='fixture-a' and e.schema_version=1
    and e.provenance='synthetic-ed25519-v1' and e.kind='credit' and e.direction='incoming'
    and e.provider_status='confirmed' and exists(
      select from payshap_test.deliveries d where d.receipt_id=e.receipt_id
      and d.outcome='accepted' and d.issuer='storenest-synthetic' and d.key_id='active'
      and d.digest=e.digest)
$$;

-- Advisory serialization covers all lifecycle events on one transaction, even
-- when an inconsistent later message names a different reference.
create function payshap_test.evaluate(r uuid) returns void
language plpgsql set search_path='' as $$
declare
  e payshap_test.inbox%rowtype;
  a payshap_test.attempts%rowtype;
  o public.storefront_orders%rowtype;
  existing payshap_test.confirmations%rowtype;
  why text;
  approved boolean;
  line jsonb;
  price numeric;
  total bigint:=0;
  changed text;
begin
  select * into strict e from payshap_test.inbox where receipt_id=r;
  perform pg_advisory_xact_lock(4201,hashtext(e.provider||':'||e.transaction_id::text));
  select * into existing from payshap_test.confirmations
    where provider=e.provider and transaction_id=e.transaction_id;
  if existing.id is not null then
    select * into strict a from payshap_test.attempts where id=existing.attempt_id;
  elsif e.reference is not null then
    select * into a from payshap_test.attempts where reference=e.reference;
  end if;
  if a.id is not null then
    select * into strict o from public.storefront_orders where id=a.order_id for update;
    select approved_flag.approved into approved from payshap_test.destinations approved_flag
      where id=a.destination_id and version=a.destination_version and environment='test' for share;
    for line in select value from jsonb_array_elements(o.items) order by value->>'item_id' loop
      select i.price into price from public.business_items i where i.business_id=o.business_id
        and i.id=(line->>'item_id')::uuid and i.is_available and i.item_type='product' for share;
      if not found or price<=0 or price*100<>trunc(price*100)
        or coalesce(line->>'quantity','') !~ '^([1-9]|[1-4][0-9]|50)$'
        or coalesce(line->'selection','{}'::jsonb)<>'{}'::jsonb then
        total:=-1; exit;
      end if;
      total:=total+(price*100)::bigint*(line->>'quantity')::integer;
    end loop;
    select * into strict a from payshap_test.attempts where id=a.id for update;
  end if;

  why:=case
    when e.kind in ('reversal','correction') then e.kind
    when exists(select from payshap_test.deliveries l where l.receipt_id=r and l.outcome='conflict')
      then 'event_conflict'
    when e.kind='request' then 'request_'||e.provider_status
    when exists(select from payshap_test.inbox x where x.provider=e.provider and x.transaction_id=e.transaction_id
      and x.kind in ('reversal','correction')) then 'disputed_history'
    when exists(select from payshap_test.inbox x where x.provider=e.provider and x.transaction_id=e.transaction_id
      and x.kind='credit' and ((x.amount_cents,x.currency,x.reference,x.destination_id,x.destination_version)
        is distinct from (e.amount_cents,e.currency,e.reference,e.destination_id,e.destination_version)
        or (x.provider_status='failed' and e.provider_status='confirmed')
        or (x.provider_status='confirmed' and e.provider_status='failed')
        or (x.provider_status='confirmed' and e.provider_status in ('pending','notified') and e.provider_at>x.provider_at)
        or (e.provider_status='confirmed' and x.provider_status in ('pending','notified') and x.provider_at>e.provider_at)))
      then 'contradictory_evidence'
    when e.provider_status='failed' then 'failed'
    when e.provider_status in ('pending','notified') then
      case when existing.id is null then 'pending_verification' else 'superseded' end
    when not payshap_test.authoritative(e) then 'unverified_source'
    when existing.id is not null then 'duplicate_transaction'
    when e.reference is null then 'missing_reference'
    when a.id is null then 'unknown_reference'
    when a.environment<>e.environment or a.method<>'payshap' or o.payment_method<>'payshap' then 'other_method'
    when a.owner_id is distinct from o.customer_user_id then 'owner_changed'
    when o.payment_status<>'unpaid' then 'already_paid_or_ineligible'
    when o.status<>'new' then 'ineligible_order'
    when approved is not true or (a.destination_id,a.destination_version)<>(e.destination_id,e.destination_version)
      then 'wrong_destination'
    when a.currency<>'ZAR' or e.currency<>a.currency then 'wrong_currency'
    when a.status='matched' then 'additional_credit'
    when a.status='cancelled' then 'cancelled'
    when a.status='expired' or clock_timestamp()>=a.expires_at or e.occurred_at>=a.expires_at
      or e.received_at>=a.expires_at then 'expired'
    when a.status<>'pending' or a.order_version<>(extract(epoch from o.updated_at)*1000000)::bigint
      or total<>a.amount_cents or o.subtotal*100<>total then 'stale_order'
    when e.occurred_at<date_trunc('milliseconds',a.created_at) or e.occurred_at>e.received_at then 'invalid_time'
    when e.amount_cents<a.amount_cents then 'underpayment_or_partial'
    when e.amount_cents>a.amount_cents then 'overpayment'
    when exists(select from payshap_test.inbox x where x.reference=e.reference and x.kind='credit'
      and x.provider_status='confirmed' and (x.provider,x.transaction_id)<>(e.provider,e.transaction_id))
      then 'ambiguous_credits'
    when exists(select from payshap_test.decisions d where d.attempt_id=a.id and d.review) then 'prior_exception'
    else 'matched' end;
  if why='expired' and a.status='pending' and clock_timestamp()>=a.expires_at then
    update payshap_test.attempts set status='expired' where id=a.id;
  end if;
  if why='matched' then
    update payshap_test.attempts set status='matched' where id=a.id and status='pending' returning status into strict changed;
    if changed='matched' then
      insert into payshap_test.confirmations(receipt_id,provider,transaction_id,attempt_id,order_id)
        values(r,e.provider,e.transaction_id,a.id,o.id);
    else why:='expired'; end if;
  end if;
  insert into payshap_test.decisions(receipt_id,attempt_id,reason,review)
    values(r,a.id,why,why not in ('matched','pending_verification','superseded','request_created',
      'request_approved','duplicate_transaction','failed'));
end $$;

create function payshap_test.discover() returns integer language plpgsql security definer set search_path='' as $$
declare n integer;
begin
  insert into payshap_test.jobs(receipt_id)
    select i.receipt_id from payshap_test.inbox i where not exists
      (select from payshap_test.jobs j where j.receipt_id=i.receipt_id)
    order by i.received_at,i.receipt_id limit 128 on conflict do nothing;
  get diagnostics n=row_count;
  return n;
end $$;
create function payshap_test.process_one() returns boolean language plpgsql security definer set search_path='' as $$
declare j payshap_test.jobs%rowtype;
begin
  select * into j from payshap_test.jobs where finished_at is null and next_try<=clock_timestamp()
    order by next_try,receipt_id limit 1 for update skip locked;
  if not found then return false; end if;
  begin
    perform payshap_test.evaluate(j.receipt_id);
    update payshap_test.jobs set finished_at=clock_timestamp() where receipt_id=j.receipt_id;
  exception when others then
    -- This subtransaction unwinds the entire claim, including its audit trigger.
    update payshap_test.jobs set retries=retries+1,last_error=sqlstate,
      next_try=clock_timestamp()+interval '40 milliseconds'*(retries+1),
      finished_at=case when retries=2 then clock_timestamp() end where receipt_id=j.receipt_id;
    if j.retries=2 then
      insert into payshap_test.decisions(receipt_id,reason,review) values(j.receipt_id,'processing_failed',true);
    end if;
  end;
  return true;
end $$;

-- Read-only hold check also covers evidence arriving before the next scan
-- and a conflicting delivery which Step 4 rejected without a second inbox row.
create function payshap_test.payment_view(a payshap_test.attempts) returns text
language sql stable set search_path='' as $$
  select case
    when a.status in ('expired','cancelled') then a.status
    when a.status='failed' then 'review'
    when exists(select from payshap_test.inbox i
      left join payshap_test.decisions d using(receipt_id)
      where (i.reference=a.reference or d.attempt_id=a.id or exists(
        select from payshap_test.confirmations c where c.attempt_id=a.id and
        (c.provider,c.transaction_id)=(i.provider,i.transaction_id)))
      and (d.review or exists(select from payshap_test.deliveries l
        where l.receipt_id=i.receipt_id and l.outcome='conflict'))) then 'review'
    when exists(select from payshap_test.inbox i where
      (i.reference=a.reference or exists(select from payshap_test.confirmations c where c.attempt_id=a.id
        and (c.provider,c.transaction_id)=(i.provider,i.transaction_id)))
      and not exists(select from payshap_test.decisions d where d.receipt_id=i.receipt_id)) then 'verifying'
    when a.status='matched' then 'verified'
    when exists(select from payshap_test.decisions d where d.attempt_id=a.id
      and d.reason='pending_verification') then 'verifying'
    else 'pending' end
$$;
create or replace function payshap_test.project(a payshap_test.attempts) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('id',a.id,'reference',a.reference,'amountCents',a.amount_cents::text,
    'currency',a.currency,'status',a.status,'expiresAt',a.expires_at,'createdAt',a.created_at,
    'verification',payshap_test.payment_view(a))
$$;
create function payshap_test.review_queue() returns table(receipt uuid,attempt uuid,reason text,recorded timestamptz)
language sql stable security definer set search_path='' as $$
  select d.receipt_id,d.attempt_id,d.reason,d.decided_at from payshap_test.decisions d where d.review
  union all
  select l.receipt_id,d.attempt_id,'event_conflict',l.recorded_at from payshap_test.deliveries l
    left join payshap_test.decisions d using(receipt_id) where l.outcome='conflict'
$$;
create function payshap_test.ready_for_accounting() returns table(confirmation uuid,order_id uuid,amount_cents bigint)
language sql stable security definer set search_path='' as $$
  select c.id,c.order_id,a.amount_cents from payshap_test.confirmations c
    join payshap_test.attempts a on a.id=c.attempt_id
    join payshap_test.destinations v on v.id=a.destination_id and v.version=a.destination_version
    where v.approved and a.status='matched' and payshap_test.payment_view(a)='verified'
$$;
revoke all on function payshap_test.guard_confirmed_order(),payshap_test.authoritative(payshap_test.inbox),
  payshap_test.evaluate(uuid),payshap_test.discover(),payshap_test.process_one(),
  payshap_test.payment_view(payshap_test.attempts),payshap_test.review_queue(),payshap_test.ready_for_accounting()
  from public,anon,authenticated,service_role,ps_backend,ps_ingest;
grant execute on function payshap_test.discover(),payshap_test.process_one() to ps_detector;
grant execute on function payshap_test.review_queue() to ps_reviewer;
grant execute on function payshap_test.ready_for_accounting() to ps_handoff;
commit;
