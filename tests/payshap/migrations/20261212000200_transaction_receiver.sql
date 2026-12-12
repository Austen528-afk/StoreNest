-- Test-only extension of 20261212000100. No public RPC or production route.
begin;
do $$
begin
  if current_database()<>'payshap_synthetic' or current_setting('listen_addresses')<>'127.0.0.1'
    or current_setting('storenest.fixture',true) is distinct from 'payshap_v1' then
    raise exception 'isolated PayShap fixture required';
  end if;
end $$;
create role ps_ingest nologin;
create role ps_recorder nologin;

create table payshap_test.inbox (
  receipt_id uuid primary key default gen_random_uuid(),
  environment text not null default 'test' check(environment='test'),
  schema_version integer not null check(schema_version=1),
  provider text not null check(provider in ('fixture-a','fixture-b')),
  event_id uuid not null,
  transaction_id uuid not null,
  kind text not null, direction text not null, provider_status text not null,
  reference text collate "C" check(reference ~ '^[A-Z0-9]{1,32}$'),
  amount_cents bigint not null check(amount_cents between 1 and 999999999999),
  currency text not null check(currency='ZAR'),
  destination_id uuid not null, destination_version integer not null,
  occurred_at timestamptz not null, provider_at timestamptz not null,
  received_at timestamptz not null default clock_timestamp(),
  provenance text not null default 'synthetic-ed25519-v1' check(provenance='synthetic-ed25519-v1'),
  processing text not null default 'received' check(processing='received'),
  evidence bytea not null check(octet_length(evidence) between 1 and 8192),
  digest bytea generated always as (extensions.digest(evidence,'sha256')) stored,
  unique(environment,provider,event_id),
  foreign key(destination_id,destination_version) references payshap_test.destinations(id,version),
  check(occurred_at<=provider_at),
  check((kind='credit' and direction='incoming' and provider_status in ('notified','pending','failed','confirmed'))
    or (kind='request' and direction='outgoing' and provider_status in ('created','approved'))
    or (kind='reversal' and direction='outgoing' and provider_status='reversed')
    or (kind='correction' and direction in ('incoming','outgoing') and provider_status='corrected'))
);
create index ps_transaction_history on payshap_test.inbox(provider,transaction_id,provider_at);
create index ps_received on payshap_test.inbox(received_at);

create table payshap_test.deliveries (
  issuer text not null check(issuer ~ '^[a-z][a-z0-9-]{0,39}$'),
  nonce uuid not null, key_id text not null check(key_id ~ '^[a-z][a-z0-9-]{0,39}$'),
  signed_at timestamptz not null, recorded_at timestamptz not null default clock_timestamp(),
  receipt_id uuid not null references payshap_test.inbox(receipt_id),
  outcome text not null check(outcome in ('accepted','retry','conflict')),
  digest bytea not null check(octet_length(digest)=32),
  primary key(issuer,nonce)
);
create index ps_receipt_deliveries on payshap_test.deliveries(receipt_id);
create table payshap_test.security_log (
  id uuid primary key default gen_random_uuid(),
  reason text not null check(reason in ('conflict','replay')),
  recorded_at timestamptz not null default clock_timestamp(),
  issuer text not null,nonce uuid not null,
  foreign key(issuer,nonce) references payshap_test.deliveries(issuer,nonce)
);

-- An ingestion login can execute just one operation. Its definer can append
-- evidence and inspect test destinations, with no order or accounting rights.
grant usage on schema payshap_test to ps_ingest,ps_recorder;
grant usage on schema extensions to ps_recorder;
grant select on payshap_test.destinations to ps_recorder;
create policy ps_destination_read on payshap_test.destinations for select to ps_recorder using (approved);
create function payshap_test.block_evidence_change() returns trigger
language plpgsql set search_path='' as $$
begin raise exception 'append only'; end $$;
revoke all on function payshap_test.block_evidence_change() from public;
do $$
declare t text;
begin
  foreach t in array array['inbox','deliveries','security_log'] loop
    execute format('alter table payshap_test.%I enable row level security',t);
    execute format('revoke all on payshap_test.%I from public,anon,authenticated,service_role,ps_backend,ps_operator,ps_ingest',t);
    execute format('grant insert on payshap_test.%I to ps_recorder',t);
    execute format('create policy ps_append on payshap_test.%I for insert to ps_recorder with check(true)',t);
    if t<>'security_log' then
      execute format('grant select on payshap_test.%I to ps_recorder',t);
      execute format('create policy ps_read on payshap_test.%I for select to ps_recorder using(true)',t);
    end if;
    execute format('create trigger ps_append_only before update or delete or truncate on payshap_test.%I
      for each statement execute function payshap_test.block_evidence_change()',t);
  end loop;
end $$;

create function payshap_test.receive(p_issuer text,p_key text,p_nonce uuid,p_time bigint,p_raw bytea)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  e jsonb:=convert_from(p_raw,'UTF8')::jsonb;
  hash bytea:=extensions.digest(p_raw,'sha256');
  previous payshap_test.inbox%rowtype;
  outcome text;
begin
  -- Distinct lock namespaces. Hash collisions only serialize unrelated calls.
  perform pg_advisory_xact_lock(4101,hashtext(p_issuer||':'||p_nonce::text));
  if exists(select from payshap_test.deliveries where issuer=p_issuer and nonce=p_nonce) then
    insert into payshap_test.security_log(reason,issuer,nonce) values('replay',p_issuer,p_nonce);
    return jsonb_build_object('error','replay');
  end if;
  perform pg_advisory_xact_lock(4102,hashtext((e->>'provider')||':'||(e->>'eventId')));
  -- HTTP validation can precede pool waits and contention. Recheck at persistence.
  if p_time is null or abs(floor(extract(epoch from clock_timestamp()))-p_time)>120 then
    return jsonb_build_object('error','stale');
  end if;
  select * into previous from payshap_test.inbox
    where environment='test' and provider=e->>'provider' and event_id=(e->>'eventId')::uuid;
  if found then
    outcome:=case when previous.digest=hash and previous.evidence=p_raw then 'retry' else 'conflict' end;
  else
    if not exists(select from payshap_test.destinations
        where id=(e->>'destinationId')::uuid and version=(e->>'destinationVersion')::integer
          and approved and environment='test') then
      return jsonb_build_object('error','destination');
    end if;
    insert into payshap_test.inbox(environment,schema_version,provider,event_id,transaction_id,
      kind,direction,provider_status,reference,amount_cents,currency,destination_id,destination_version,
      occurred_at,provider_at,evidence)
    values(e->>'environment',(e->>'schemaVersion')::integer,e->>'provider',(e->>'eventId')::uuid,
      (e->>'transactionId')::uuid,e->>'type',e->>'direction',e->>'status',e->>'reference',
      (e->>'amountCents')::bigint,e->>'currency',(e->>'destinationId')::uuid,
      (e->>'destinationVersion')::integer,(e->>'occurredAt')::timestamptz,
      (e->>'providerAt')::timestamptz,p_raw) returning * into previous;
    outcome:='accepted';
  end if;
  insert into payshap_test.deliveries(issuer,nonce,key_id,signed_at,receipt_id,outcome,digest)
    values(p_issuer,p_nonce,p_key,to_timestamp(p_time),previous.receipt_id,outcome,hash);
  if outcome='conflict' then
    insert into payshap_test.security_log(reason,issuer,nonce) values('conflict',p_issuer,p_nonce);
    return jsonb_build_object('error','conflict');
  end if;
  return jsonb_build_object('receiptId',previous.receipt_id,'receivedAt',previous.received_at);
end $$;
grant create on schema payshap_test to ps_recorder;
alter function payshap_test.receive(text,text,uuid,bigint,bytea) owner to ps_recorder;
revoke create on schema payshap_test from ps_recorder;
revoke all on function payshap_test.receive(text,text,uuid,bigint,bytea) from public,anon,authenticated,service_role,ps_backend,ps_operator;
grant execute on function payshap_test.receive(text,text,uuid,bigint,bytea) to ps_ingest;
commit;
