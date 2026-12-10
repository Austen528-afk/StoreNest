-- Isolated development evidence only. Orders and financial records are outside this RPC.
create role eft_dev_ingestor nologin noinherit;
grant eft_dev_ingestor to authenticator;

create table storenest_private.development_eft_events (
  provider text not null,
  event_id text not null,
  transaction_id text not null,
  account_id text not null,
  reference text not null,
  amount_cents bigint not null check (amount_cents between 1 and 9007199254740991),
  currency text not null check (currency = 'ZAR'),
  direction text not null check (direction = 'credit'),
  settlement_status text not null check (settlement_status in ('pending','settled','reversed')),
  event_time timestamptz not null,
  signature_hex text not null check (signature_hex ~ '^[a-f0-9]{64}$'),
  signed_at timestamptz not null,
  received_at timestamptz not null default clock_timestamp(),
  processing_state text not null default 'received' check (processing_state = 'received'),
  evidence_type text not null default 'development' check (evidence_type = 'development'),
  authenticated_body text not null check (octet_length(authenticated_body) between 1 and 16384),
  primary key (provider,event_id),
  unique(provider,account_id,transaction_id,settlement_status)
);
alter table storenest_private.development_eft_events enable row level security;
revoke all on storenest_private.development_eft_events from public,anon,authenticated,service_role,eft_dev_ingestor;

create function public.ingest_dev_eft_event(p_body text,p_signed_at bigint,p_signature text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  event jsonb;
  existing_body text;
begin
  if p_body is null or octet_length(p_body) not between 1 and 16384 then
    raise exception 'Invalid event size';
  end if;
  event := p_body::jsonb;
  insert into storenest_private.development_eft_events
    (provider,event_id,transaction_id,account_id,reference,amount_cents,currency,direction,
     settlement_status,event_time,signed_at,signature_hex,authenticated_body)
  values (event->>'provider',event->>'event_id',event->>'transaction_id',event->>'account_id',
    event->>'reference',(event->>'amount_cents')::bigint,event->>'currency',event->>'direction',
    event->>'status',(event->>'event_time')::timestamptz,to_timestamp(p_signed_at),p_signature,p_body)
  on conflict do nothing;
  if found then return 'stored'; end if;
  select authenticated_body into existing_body from storenest_private.development_eft_events
    where provider=event->>'provider' and event_id=event->>'event_id';
  if existing_body::jsonb = event then return 'duplicate'; end if;
  return 'conflict';
end $$;
revoke all on function public.ingest_dev_eft_event(text,bigint,text) from public,anon,authenticated,service_role;
grant usage on schema public to eft_dev_ingestor;
grant execute on function public.ingest_dev_eft_event(text,bigint,text) to eft_dev_ingestor;
