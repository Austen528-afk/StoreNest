-- The immutable receipt remains the evidence of authentication. Store one separate
-- outcome per receipt, including different lifecycle events for the same credit.
create table storenest_private.development_eft_detections (
  provider text not null,
  event_id text not null,
  detection_state text not null default 'received',
  attempts bigint not null default 0,
  completed_at timestamptz,
  retry_at timestamptz,
  error_sqlstate text,
  primary key (provider, event_id),
  foreign key (provider, event_id)
    references storenest_private.development_eft_events(provider, event_id),
  check (
    (detection_state = 'received' and attempts = 0 and completed_at is null and retry_at is null and error_sqlstate is null)
    or (detection_state in ('detected','ignored') and attempts > 0 and completed_at is not null and retry_at is null and error_sqlstate is null)
    or (detection_state = 'error' and attempts > 0 and completed_at is null and retry_at is not null and error_sqlstate is not null)
  )
);
alter table storenest_private.development_eft_detections enable row level security;
revoke all on storenest_private.development_eft_detections from public,anon,authenticated,service_role,eft_dev_ingestor;
create index eft_detection_retry_due on storenest_private.development_eft_detections(retry_at)
  where detection_state = 'error';

create function storenest_private.detect_development_eft(p_provider text, p_event_id text)
returns void language plpgsql set search_path = '' as $$
declare
  outcome text;
begin
  -- Called only for a just-enqueued row or a row locked by the retry worker.
  select case when e.direction = 'credit' and e.evidence_type = 'development'
              then 'detected' else 'ignored' end into strict outcome
    from storenest_private.development_eft_events e
    where e.provider = p_provider and e.event_id = p_event_id;
  update storenest_private.development_eft_detections
    set detection_state = outcome, completed_at = clock_timestamp(),
        attempts = attempts + 1, error_sqlstate = null, retry_at = null
    where provider = p_provider and event_id = p_event_id;
exception when others then
  -- Persist a diagnostic code only. Failure to persist this update aborts the
  -- ingest transaction, so the sender cannot get a false acknowledgement.
  update storenest_private.development_eft_detections
    set detection_state = 'error', attempts = attempts + 1, error_sqlstate = SQLSTATE,
        retry_at = clock_timestamp() + interval '1 second' * least(60, 1 + attempts)
    where provider = p_provider and event_id = p_event_id;
end $$;
revoke all on function storenest_private.detect_development_eft(text,text)
  from public, anon, authenticated, service_role, eft_dev_ingestor;

create function storenest_private.on_development_eft_receipt()
returns trigger language plpgsql set search_path = '' as $$
begin
  insert into storenest_private.development_eft_detections(provider,event_id)
    values (new.provider,new.event_id);
  perform storenest_private.detect_development_eft(new.provider,new.event_id);
  return new;
end $$;
revoke all on function storenest_private.on_development_eft_receipt()
  from public, anon, authenticated, service_role, eft_dev_ingestor;

create trigger detect_development_eft_after_ingest after insert
  on storenest_private.development_eft_events for each row
  execute function storenest_private.on_development_eft_receipt();

-- Include previously authenticated Step 3/4 evidence. No audit rows are rewritten.
do $$
declare
  receipt record;
begin
  for receipt in
    insert into storenest_private.development_eft_detections(provider,event_id)
      select provider,event_id from storenest_private.development_eft_events
      on conflict do nothing returning provider,event_id
  loop
    perform storenest_private.detect_development_eft(receipt.provider,receipt.event_id);
  end loop;
end $$;

create role eft_detection_worker nologin;
create role eft_detection_reader nologin;
grant usage on schema storenest_private to eft_detection_worker, eft_detection_reader;

create function storenest_private.retry_development_eft_detections()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  job record;
  processed integer := 0;
begin
  for job in select provider,event_id from storenest_private.development_eft_detections
    where detection_state = 'error' and retry_at <= clock_timestamp()
    order by retry_at,provider,event_id limit 32 for update skip locked
  loop
    perform storenest_private.detect_development_eft(job.provider,job.event_id);
    processed := processed + 1;
  end loop;
  return processed;
end $$;
revoke all on function storenest_private.retry_development_eft_detections()
  from public, anon, authenticated, service_role, eft_dev_ingestor;
grant execute on function storenest_private.retry_development_eft_detections() to eft_detection_worker;

create view storenest_private.development_eft_detection_history as
  select e.provider, e.event_id, e.account_id, e.transaction_id, e.direction, e.reference,
    e.amount_cents, e.currency, e.settlement_status, e.event_time, e.received_at, e.evidence_type,
    d.detection_state, d.completed_at, d.attempts, d.retry_at, d.error_sqlstate
  from storenest_private.development_eft_events e
  join storenest_private.development_eft_detections d using(provider,event_id);
revoke all on storenest_private.development_eft_detection_history
  from public, anon, authenticated, service_role, eft_dev_ingestor;
grant select on storenest_private.development_eft_detection_history to eft_detection_reader;
