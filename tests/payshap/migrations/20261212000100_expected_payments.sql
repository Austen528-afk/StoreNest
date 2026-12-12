-- Disposable cluster ONLY. Never place in the Supabase deployment path.
begin;
do $$
begin
  if current_database() <> 'payshap_synthetic' or current_setting('listen_addresses') <> '127.0.0.1'
     or current_setting('storenest.fixture',true) is distinct from 'payshap_v1' then
    raise exception 'isolated PayShap fixture required';
  end if;
end $$;
create schema payshap_test;
create role ps_backend nologin;
create role ps_operator nologin;
revoke all on schema payshap_test from public, anon, authenticated, service_role;
alter default privileges in schema payshap_test revoke execute on functions from public;

create table payshap_test.destinations (
  id uuid not null, version integer not null check(version > 0),
  environment text not null default 'test' check(environment='test'),
  token text not null check(token ~ '^DEMO_[A-Z]{1,24}$'),
  approved boolean not null default false,
  reference_length smallint not null default 16 check(reference_length between 14 and 20),
  ttl_seconds integer not null default 900 check(ttl_seconds between 1 and 3600),
  primary key(id,version)
);
create unique index ps_one_approved on payshap_test.destinations(environment) where approved;

create table payshap_test.attempts (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.storefront_orders(id),
  owner_id uuid not null references auth.users(id),
  order_version bigint not null check(order_version>0),
  reference text collate "C" not null constraint ps_reference_unique unique
    check(reference ~ '^[A-Z0-9]{14,20}$'),
  amount_cents bigint not null check(amount_cents between 1 and 999999999999),
  currency text not null default 'ZAR' check(currency='ZAR'),
  method text not null default 'payshap' check(method='payshap'),
  environment text not null default 'test' check(environment='test'),
  destination_id uuid not null, destination_version integer not null,
  foreign key(destination_id,destination_version) references payshap_test.destinations(id,version),
  status text not null default 'pending' check(status in ('pending','expired','cancelled','failed')),
  created_at timestamptz not null, expires_at timestamptz not null,
  updated_at timestamptz not null, cancelled_at timestamptz,
  check(expires_at>created_at and expires_at<=created_at+interval '1 hour'),
  check(updated_at>=created_at and (status='cancelled')=(cancelled_at is not null)),
  check(cancelled_at is null or cancelled_at=updated_at),
  check(status<>'expired' or updated_at>=expires_at)
);
create unique index ps_one_pending on payshap_test.attempts(order_id) where status='pending';
create index ps_due on payshap_test.attempts(expires_at) where status='pending';
create index ps_owner on payshap_test.attempts(owner_id,order_id);
-- Remember every successful create key, including concurrent requests that
-- coalesced into the same attempt. A delayed retry cannot start a new window.
create table payshap_test.creation_keys (
  request_id uuid primary key,
  attempt_id uuid not null references payshap_test.attempts(id)
);
create index ps_keys_attempt on payshap_test.creation_keys(attempt_id);
alter table payshap_test.creation_keys enable row level security;
create table payshap_test.history (
  seq bigint generated always as identity primary key,
  attempt_id uuid not null references payshap_test.attempts(id),
  previous_status text, new_status text not null,
  actor uuid, recorded_at timestamptz not null default clock_timestamp(),
  unique(attempt_id,new_status)
);
alter table payshap_test.destinations enable row level security;
alter table payshap_test.attempts enable row level security;
alter table payshap_test.history enable row level security;

create function payshap_test.guard_attempt() returns trigger language plpgsql
set search_path='' as $$
begin
  if tg_op='INSERT' then
    if new.status<>'pending' then raise exception 'initial state'; end if;
    return new;
  end if;
  if tg_op='DELETE' or old.status<>'pending' or new.status not in ('expired','cancelled','failed')
    or (to_jsonb(old)-array['status','updated_at','cancelled_at']) <>
       (to_jsonb(new)-array['status','updated_at','cancelled_at']) then
    raise exception 'immutable attempt';
  end if;
  new.updated_at:=clock_timestamp();
  if new.expires_at<=new.updated_at then new.status:='expired'; end if;
  new.cancelled_at:=case when new.status='cancelled' then new.updated_at end;
  return new;
end $$;
create trigger ps_guard before insert or update or delete on payshap_test.attempts
for each row execute function payshap_test.guard_attempt();

create function payshap_test.audit() returns trigger language plpgsql set search_path='' as $$
begin
  insert into payshap_test.history(attempt_id,previous_status,new_status,actor)
  values(new.id,old.status,new.status,auth.uid());
  return new;
end $$;
create trigger ps_audit after insert or update on payshap_test.attempts
for each row execute function payshap_test.audit();

-- The shared tables here are the synthetic storefront baseline only.
create function payshap_test.invalidate() returns trigger language plpgsql security definer
set search_path='' as $$
begin
  if tg_table_name='storefront_orders' then
    new.updated_at:=greatest(clock_timestamp(),old.updated_at+interval '1 microsecond');
    update payshap_test.attempts set status=case when new.payment_method<>'payshap'
      then 'cancelled' else 'failed' end where order_id=old.id and status='pending';
  elsif tg_table_name='business_items' then
    update payshap_test.attempts a set status='failed' from public.storefront_orders o
    where a.order_id=o.id and a.status='pending' and o.business_id=old.business_id
      and o.items @> jsonb_build_array(jsonb_build_object('item_id',old.id));
  else
    if tg_op='DELETE' or not old.approved or new.approved or
       (to_jsonb(old)-'approved')<>(to_jsonb(new)-'approved') then
      raise exception 'insert a new destination version';
    end if;
    update payshap_test.attempts set status='failed' where destination_id=old.id
      and destination_version=old.version and status='pending';
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
create trigger ps_change before update on public.storefront_orders
for each row execute function payshap_test.invalidate();
create trigger ps_price before update or delete on public.business_items
for each row execute function payshap_test.invalidate();
create trigger ps_rotate before update or delete on payshap_test.destinations
for each row execute function payshap_test.invalidate();

create function payshap_test.project(a payshap_test.attempts) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('id',a.id,'reference',a.reference,'amountCents',a.amount_cents::text,
    'currency',a.currency,'status',a.status,'expiresAt',a.expires_at,'createdAt',a.created_at)
$$;

create function payshap_test.open_attempt(p_order uuid,p_version bigint,p_request uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  o public.storefront_orders%rowtype;
  d payshap_test.destinations%rowtype;
  a payshap_test.attempts%rowtype;
  line jsonb;
  price numeric;
  cents bigint:=0;
  stamp timestamptz;
  candidate text;
begin
  select * into o from public.storefront_orders where id=p_order and customer_user_id=auth.uid() for update;
  if not found or o.payment_method<>'payshap' or o.status<>'new' or o.payment_status<>'unpaid'
    or (extract(epoch from o.updated_at)*1000000)::bigint is distinct from p_version
    or jsonb_typeof(o.items)<>'array' or jsonb_array_length(o.items) not between 1 and 50 then
    raise exception 'ineligible order';
  end if;
  -- Only simple products from this order's business. No unpriced extras or grouped orders.
  for line in select value from jsonb_array_elements(o.items) order by value->>'item_id' loop
    if jsonb_typeof(line)<>'object' or line-array['item_id','quantity','note','selection']<>'{}'::jsonb
      or coalesce(line->'selection','{}'::jsonb)<>'{}'::jsonb
      or coalesce(line->>'quantity','') !~ '^([1-9]|[1-4][0-9]|50)$' then
      raise exception 'unsupported line';
    end if;
    select i.price into price from public.business_items i where i.id=(line->>'item_id')::uuid
      and i.business_id=o.business_id and i.is_available and i.item_type='product' for share;
    if not found or price<=0 or price*100<>trunc(price*100) then raise exception 'invalid price'; end if;
    cents:=cents+(price*100)::bigint*(line->>'quantity')::integer;
  end loop;
  if cents<=0 or cents<>o.subtotal*100 then raise exception 'stale pricing'; end if;
  select * into strict d from payshap_test.destinations where approved and environment='test' for share;
  update payshap_test.attempts set status='expired'
    where order_id=p_order and status='pending' and expires_at<=clock_timestamp();
  select t.* into a from payshap_test.creation_keys k
    join payshap_test.attempts t on t.id=k.attempt_id where k.request_id=p_request for update of t;
  if found then
    if (a.owner_id,a.order_id,a.order_version) is distinct from (auth.uid(),o.id,p_version)
      then raise exception 'request conflict'; end if;
    return payshap_test.project(a);
  end if;
  select * into a from payshap_test.attempts where order_id=p_order and status='pending' for update;
  if found then
    insert into payshap_test.creation_keys values(p_request,a.id);
    return payshap_test.project(a);
  end if;
  for n in 1..8 loop
    candidate:=upper(left(encode(extensions.gen_random_bytes(10),'hex'),d.reference_length));
    stamp:=clock_timestamp();
    insert into payshap_test.attempts(order_id,owner_id,order_version,reference,
      amount_cents,destination_id,destination_version,created_at,updated_at,expires_at)
    values(o.id,auth.uid(),p_version,candidate,cents,d.id,d.version,stamp,stamp,
      stamp+make_interval(secs=>d.ttl_seconds))
    on conflict on constraint ps_reference_unique do nothing returning * into a;
    if found then
      insert into payshap_test.creation_keys values(p_request,a.id);
      return payshap_test.project(a);
    end if;
  end loop;
  raise exception 'reference retry exhausted';
end $$;

create function payshap_test.inspect_attempt(p_id uuid,p_cancel boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a payshap_test.attempts%rowtype;
begin
  select * into a from payshap_test.attempts
    where id=p_id and owner_id=auth.uid() for update;
  if not found then raise exception 'attempt unavailable'; end if;
  if a.status='pending' and (p_cancel or a.expires_at<=clock_timestamp()) then
    update payshap_test.attempts set status=case when p_cancel then 'cancelled' else 'expired' end
      where id=a.id returning * into a;
  end if;
  return payshap_test.project(a);
end $$;

create function payshap_test.expire_due() returns bigint language sql security definer set search_path='' as $$
  with due as (update payshap_test.attempts set status='expired'
    where status='pending' and expires_at<=clock_timestamp() returning id)
  select count(*) from due
$$;

revoke all on all tables in schema payshap_test from public,anon,authenticated,service_role,ps_backend,ps_operator;
revoke all on all functions in schema payshap_test from public,anon,authenticated,service_role,ps_backend,ps_operator;
grant usage on schema payshap_test to ps_backend,ps_operator;
grant execute on function payshap_test.open_attempt(uuid,bigint,uuid),
  payshap_test.inspect_attempt(uuid,boolean) to ps_backend;
grant execute on function payshap_test.expire_due() to ps_operator;
commit;
