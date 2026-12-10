-- Operator-owned bindings translate the development source's opaque account ID
-- into the bank identity saved at checkout. Never derive this from event metadata.
create table storenest_private.eft_dev_account_bindings (
  provider text not null, account_id text not null,
  bank_name text not null, account_holder text not null,
  account_number text not null, branch_code text not null,
  primary key(provider,account_id)
);
create table storenest_private.eft_dev_transaction_flags (
  provider text not null, transaction_id text not null, reason text not null,
  first_seen timestamptz not null default clock_timestamp(),
  primary key(provider,transaction_id,reason)
);
-- Authenticated 409s have no detection row. Keep the first signed payload
-- for each distinct conflicting report so it can be investigated separately.
create table storenest_private.eft_dev_conflict_evidence (
  provider text not null, event_id text not null, transaction_id text not null,
  body_digest bytea not null, authenticated_body text not null,
  signature_hex text not null, signed_at timestamptz not null,
  received_at timestamptz not null default clock_timestamp(),
  decision text not null check (decision in ('duplicate','needs_review')),
  primary key(provider,body_digest)
);
alter table storenest_private.eft_dev_conflict_evidence enable row level security;
revoke all on storenest_private.eft_dev_conflict_evidence from public,anon,authenticated,service_role,eft_dev_ingestor;

create table storenest_private.eft_dev_payment_claims (
  provider text not null, transaction_id text not null,
  payment_id uuid not null unique references storenest_private.expected_eft_payments(id),
  event_id text not null, primary key(provider,transaction_id),
  foreign key(provider,event_id) references storenest_private.development_eft_events(provider,event_id)
);
create table storenest_private.eft_dev_match_results (
  provider text not null, event_id text not null,
  candidate_payment_id uuid references storenest_private.expected_eft_payments(id),
  order_ids uuid[] not null, decision text not null check (decision in
    ('matched','unmatched_reference','amount_mismatch','account_mismatch','not_settled','reversed','duplicate','needs_review')),
  reason text not null, decided_at timestamptz not null default clock_timestamp(),
  primary key(provider,event_id),
  foreign key(provider,event_id) references storenest_private.development_eft_detections(provider,event_id)
);
alter table storenest_private.eft_dev_account_bindings enable row level security;
alter table storenest_private.eft_dev_payment_claims enable row level security;
alter table storenest_private.eft_dev_transaction_flags enable row level security;
alter table storenest_private.eft_dev_match_results enable row level security;
revoke all on storenest_private.eft_dev_account_bindings, storenest_private.eft_dev_payment_claims,
  storenest_private.eft_dev_transaction_flags, storenest_private.eft_dev_match_results
  from public,anon,authenticated,service_role,eft_dev_ingestor,eft_detection_reader,eft_detection_worker;
create index eft_event_transaction_history on storenest_private.development_eft_events(provider,transaction_id);

create function storenest_private.match_development_credit(src text, eid text) returns void
language plpgsql set search_path = '' as $$
declare
  e storenest_private.development_eft_events%rowtype;
  p storenest_private.expected_eft_payments%rowtype;
  binding storenest_private.eft_dev_account_bindings%rowtype;
  prior uuid;
  orders uuid[] := '{}';
  total numeric;
  valid_orders boolean;
  result text;
  detail text;
begin
  select * into strict e from storenest_private.development_eft_events where provider=src and event_id=eid;
  perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(src,e.transaction_id)::text, 6));
  if exists(select from storenest_private.eft_dev_match_results where provider=src and event_id=eid) then return; end if;

  -- A later-arriving pending report may predate settlement. Only incompatible
  -- economic facts or contradictory bank chronology raise an inconsistency.
  if exists(select from storenest_private.development_eft_events h where h.provider=src and h.transaction_id=e.transaction_id
    and ((h.account_id,h.reference,h.amount_cents,h.currency) is distinct from (e.account_id,e.reference,e.amount_cents,e.currency)
      or (h.event_time < e.event_time and array_position(array['pending','settled','reversed'],h.settlement_status)
          > array_position(array['pending','settled','reversed'],e.settlement_status))
      or (h.event_time > e.event_time and array_position(array['pending','settled','reversed'],h.settlement_status)
          < array_position(array['pending','settled','reversed'],e.settlement_status)))) then
    insert into storenest_private.eft_dev_transaction_flags(provider,transaction_id,reason)
      values(src,e.transaction_id,'inconsistent_lifecycle') on conflict do nothing;
  end if;
  if e.settlement_status='reversed' then
    insert into storenest_private.eft_dev_transaction_flags(provider,transaction_id,reason)
      values(src,e.transaction_id,'reversal') on conflict do nothing;
  end if;

  select * into p from storenest_private.expected_eft_payments where reference=e.reference and reference=e.reference collate "C";
  select payment_id into prior from storenest_private.eft_dev_payment_claims where provider=src and transaction_id=e.transaction_id;
  select * into binding from storenest_private.eft_dev_account_bindings where provider=src and account_id=e.account_id;
  if p.id is not null then
    select coalesce(array_agg(o.id order by o.id),'{}'), sum(o.subtotal*100),
      bool_and(o.customer_user_id is not distinct from p.customer_id and o.payment_method='eft' and o.payment_status='pending' and o.status='awaiting_payment')
      into orders,total,valid_orders from storenest_private.eft_payment_orders l
      join public.storefront_orders o on o.id=l.order_id where l.payment_id=p.id;
  end if;
  case
    when e.settlement_status='reversed' then result:='reversed'; detail:='bank_reversal';
    when prior is not null and p.id is not null and prior<>p.id then result:='duplicate'; detail:='transaction_claimed_elsewhere';
    when exists(select from storenest_private.eft_dev_transaction_flags where provider=src and transaction_id=e.transaction_id) then
      result:='needs_review'; detail:='flagged_transaction';
    when e.settlement_status='pending' then result:='not_settled'; detail:='pending_credit';
    when e.settlement_status<>'settled' or e.direction<>'credit' or e.evidence_type<>'development' then result:='needs_review'; detail:='ineligible_event';
    when p.id is null then result:='unmatched_reference'; detail:='unknown_reference';
    when binding.provider is null or not (p.destination @> (to_jsonb(binding)-'provider'-'account_id')) then
      result:='account_mismatch'; detail:='unverified_destination';
    when p.currency<>'ZAR' or e.currency<>p.currency or p.amount_cents<>e.amount_cents then result:='amount_mismatch'; detail:='unexpected_value';
    when e.event_time<p.created_at or e.event_time>=p.expires_at or e.received_at>=p.expires_at or e.event_time>e.received_at then
      result:='needs_review'; detail:='outside_reference_window';
    when valid_orders is not true or total is distinct from p.amount_cents or p.status<>'pending' then
      result:='needs_review'; detail:='inconsistent_checkout';
    else
      insert into storenest_private.eft_dev_payment_claims(provider,transaction_id,payment_id,event_id)
        values(src,e.transaction_id,p.id,eid) on conflict do nothing;
      if found then result:='matched'; detail:='exact_settled_credit';
      else result:='duplicate'; detail:='claim_already_reserved'; end if;
  end case;
  insert into storenest_private.eft_dev_match_results(provider,event_id,candidate_payment_id,order_ids,decision,reason)
    values(src,eid,p.id,orders,result,detail);
end $$;
revoke all on function storenest_private.match_development_credit(text,text) from public,anon,authenticated,service_role,eft_dev_ingestor;

create function storenest_private.on_development_credit_detected() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform storenest_private.match_development_credit(new.provider,new.event_id);
  return new;
end $$;
revoke all on function storenest_private.on_development_credit_detected() from public,anon,authenticated,service_role,eft_dev_ingestor;
create trigger match_detected_eft after update of detection_state on storenest_private.development_eft_detections
for each row when (new.detection_state='detected' and old.detection_state is distinct from new.detection_state)
execute function storenest_private.on_development_credit_detected();

-- Preserve the existing RPC, its signature, grants and HTTP outcomes. If a
-- previously occupied event identity is submitted with contradictory facts,
-- quarantine both affected transaction identities, even though ingestion returns 409.
create or replace function public.ingest_dev_eft_event(p_body text,p_signed_at bigint,p_signature text) returns text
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
  insert into storenest_private.eft_dev_conflict_evidence
    (provider,event_id,transaction_id,body_digest,authenticated_body,signature_hex,signed_at,decision)
    values(event->>'provider',event->>'event_id',event->>'transaction_id',sha256(convert_to(event::text,'UTF8')),
      p_body,p_signature,to_timestamp(p_signed_at),
      case when exists (select from storenest_private.eft_dev_payment_claims c
        join storenest_private.expected_eft_payments p on p.reference=event->>'reference' collate "C"
        where c.provider=event->>'provider' and c.transaction_id=event->>'transaction_id' and c.payment_id<>p.id)
        then 'duplicate' else 'needs_review' end)
    on conflict do nothing;
  insert into storenest_private.eft_dev_transaction_flags(provider,transaction_id,reason)
    select event->>'provider', affected.tx,'conflicting_delivery' from (
      select transaction_id as tx from storenest_private.development_eft_events
        where provider=event->>'provider' and (event_id=event->>'event_id' or
          (account_id=event->>'account_id' and transaction_id=event->>'transaction_id' and settlement_status=event->>'status'))
      union select event->>'transaction_id'
    ) affected order by affected.tx on conflict do nothing;
  return 'conflict';
end $$;
-- Preserve pre-migration detections. Historical HTTP 409 evidence was not
-- retained by Step 3; historical settlements cannot be safely claimed.
insert into storenest_private.eft_dev_transaction_flags(provider,transaction_id,reason)
  select distinct provider,transaction_id,'historical_evidence' from storenest_private.development_eft_events
  on conflict do nothing;
do $$
declare d record;
begin
  for d in select provider,event_id from storenest_private.development_eft_detections where detection_state='detected' loop
    perform storenest_private.match_development_credit(d.provider,d.event_id);
  end loop;
end $$;

create role eft_match_reader nologin;
grant usage on schema storenest_private to eft_match_reader;
create view storenest_private.development_eft_matching_history as
select e.provider,e.account_id,e.transaction_id,e.event_id,e.reference,e.amount_cents,e.currency,
  e.settlement_status,e.event_time,e.received_at,e.evidence_type,m.candidate_payment_id,m.order_ids,
  m.decision as original_decision,m.reason,m.decided_at,
  case when m.decision='matched' and f.flags is not null then 'needs_review' else m.decision end as matching_outcome,
  coalesce(f.flags,'{}') as transaction_flags
from storenest_private.eft_dev_match_results m join storenest_private.development_eft_events e using(provider,event_id)
left join lateral (select array_agg(reason order by reason) as flags from storenest_private.eft_dev_transaction_flags
  where provider=e.provider and transaction_id=e.transaction_id) f on true;
revoke all on storenest_private.development_eft_matching_history from public,anon,authenticated,service_role,eft_dev_ingestor;
grant select on storenest_private.development_eft_matching_history to eft_match_reader;

create view storenest_private.development_eft_matching_conflicts as
select provider,event_id,transaction_id,authenticated_body::jsonb->>'account_id' as account_id,
       authenticated_body::jsonb->>'reference' as reference,
       (authenticated_body::jsonb->>'amount_cents')::bigint as amount_cents,
       decision,received_at,'development'::text as evidence_type
from storenest_private.eft_dev_conflict_evidence;
revoke all on storenest_private.development_eft_matching_conflicts from public,anon,authenticated,service_role,eft_dev_ingestor;
grant select on storenest_private.development_eft_matching_conflicts to eft_match_reader;
