-- Apply only after the historical EFT schema, in the disposable receiver database.
begin;
do $$ begin
  if current_database() <> 'bridge_step4_dev' then raise exception 'Disposable database required'; end if;
end $$;
create role bridge_match_local nologin;
set local role bridge_owner;
set local search_path=bridge,pg_catalog;
create table destination_identity (
  destination uuid primary key references destinations,
  -- SHA-256 of the canonical JSONB array [bank, holder, account number, branch].
  digest bytea not null check(octet_length(digest)=32)
);
alter table destination_identity enable row level security;
create function bind_destination(d uuid, identity_digest bytea) returns void
language sql security definer set search_path=pg_catalog,bridge,pg_temp as $$
  insert into bridge.destination_identity values(d,identity_digest);
$$;
grant execute on function bind_destination(uuid,bytea) to bridge_admin_local;

alter table queue add column lease uuid, add column due timestamptz not null default '-infinity',
  add column attempts integer not null default 0, add column finished boolean not null default false;
create index candidate_due on queue(due,queued_at) where not finished;
create index matching_observations on evidence(reference,destination,amount_cents) where reference is not null;
create table decisions (
  receipt uuid primary key references evidence,
  state text not null check(state in ('detected_awaiting_independent_verification','review_required','not_eligible','conflicting_evidence')),
  reason text not null, checkout uuid, customer uuid, orders uuid[] not null,
  provenance text not null default 'synthetic_unverified' check(provenance='synthetic_unverified'),
  decided_at timestamptz not null default clock_timestamp()
);
alter table decisions enable row level security;
create unique index one_detected_candidate on decisions(checkout) where state='detected_awaiting_independent_verification';
create index decisions_checkout on decisions(checkout);
-- The projection owner alone reads through application RLS. Expose only to the
-- non-login Bridge routine owner. No application-table grants to runtime roles.
reset role;
create function bridge.checkout_projection(ref text, dest uuid)
returns table(checkout uuid,customer uuid,orders uuid[],cents bigint,currency text,created timestamptz,
  expires timestamptz,bound boolean,eligible boolean,claimed boolean)
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
 select p.id,p.customer_id,g.ids,p.amount_cents,p.currency,p.created_at,p.expires_at,
   exists(select from bridge.destination_identity d where d.destination=dest and d.digest=
     sha256(convert_to(jsonb_build_array(p.destination->>'bank_name',p.destination->>'account_holder',
       p.destination->>'account_number',p.destination->>'branch_code')::text,'UTF8'))),
   p.status='pending' and g.valid and g.total=p.amount_cents and g.stores=(
     select array_agg((item->>'business_id')::uuid order by (item->>'business_id')::uuid)
     from jsonb_array_elements(p.basket) item),
   exists(select from storenest_private.eft_dev_payment_claims c where c.payment_id=p.id)
 from storenest_private.expected_eft_payments p
 cross join lateral (
   select array_agg(o.id order by o.id) ids,array_agg(o.business_id order by o.business_id) stores,
     sum(o.subtotal*100) total,bool_and(o.customer_user_id is not distinct from p.customer_id
       and o.payment_method='eft' and o.payment_status='pending' and o.status='awaiting_payment') valid
   from storenest_private.eft_payment_orders l join public.storefront_orders o on o.id=l.order_id
   where l.payment_id=p.id
 ) g where p.reference collate "C"=ref collate "C";
$$;
revoke all on function bridge.checkout_projection(text,uuid) from public;
grant execute on function bridge.checkout_projection(text,uuid) to bridge_owner;

set local role bridge_owner;
create function claim_candidates(batch integer) returns table(id uuid,token uuid)
language sql security definer set search_path=pg_catalog,bridge,pg_temp as $$
 with ready as (select receipt from bridge.queue where not finished and due<=clock_timestamp()
   order by due,queued_at,receipt limit greatest(0,least(batch,32)) for update skip locked)
 update bridge.queue q set lease=gen_random_uuid(),due=clock_timestamp()+interval '60 seconds',attempts=attempts+1
 from ready where q.receipt=ready.receipt returning q.receipt,q.lease;
$$;
create function decide_candidate(id uuid,token uuid) returns text language plpgsql security definer
set search_path=pg_catalog,bridge,pg_temp as $$
declare e bridge.evidence%rowtype; p record; n integer; state_value text:='review_required';
  why text; cid uuid; uid uuid; linked uuid[]:='{}'; tries integer;
begin
  select attempts into tries from bridge.queue where receipt=id and lease=token and due>clock_timestamp()
    and not finished for update;
  if not found then return 'stale_lease'; end if;
  select * into strict e from bridge.evidence where receipt=id;
  if e.reference is not null then
    perform pg_advisory_xact_lock(hashtextextended(e.reference,6196));
  end if;
  if exists(select from bridge.conflicts where receipt=id) then
    state_value:='conflicting_evidence'; why:='receipt_conflict';
  elsif not exists(select from bridge.devices d join bridge.device_keys k on k.device=d.id
    where d.id=e.device and d.destination=e.destination and d.revoked_at is null and k.fingerprint=e.fingerprint)
    or e.provenance<>'synthetic_unverified' or e.direction<>'credit' or e.currency<>'ZAR' then why:='ineligible_source';
  elsif e.reference is null or e.reference collate "C" !~ '^SN[0-9A-F]{14}$' then why:='invalid_reference';
  else
    select count(*) into n from bridge.checkout_projection(e.reference,e.destination);
    if n=0 then why:='checkout_not_visible';
    elsif n<>1 then why:='ambiguous_reference';
    else
      select * into strict p from bridge.checkout_projection(e.reference,e.destination);
      if p.bound is not true then why:='destination_mismatch';
      elsif p.currency<>'ZAR' or p.cents<>e.amount_cents then state_value:='not_eligible'; why:='amount_or_currency';
      elsif p.claimed or p.eligible is not true then why:='checkout_ineligible';
      elsif e.posted_at::timestamptz<p.created or e.captured_at::timestamptz<e.posted_at::timestamptz
        or e.captured_at::timestamptz>e.received_at+interval '5 minutes'
        or greatest(e.received_at,e.captured_at::timestamptz,clock_timestamp())>=p.expires then why:='outside_window';
      else
        cid:=p.checkout; uid:=p.customer; linked:=p.orders;
        if exists(select from bridge.decisions where checkout=cid and receipt<>id)
          or exists(select from bridge.evidence other where other.receipt<>id
            and other.reference=e.reference and other.destination=e.destination
            and other.amount_cents=e.amount_cents and other.posted_at::timestamptz>=p.created
            and other.received_at<p.expires) then
          state_value:='conflicting_evidence'; why:='competing_evidence';
          update bridge.decisions set state=state_value,reason=why,decided_at=clock_timestamp()
            where checkout=cid and state='detected_awaiting_independent_verification';
        else state_value:='detected_awaiting_independent_verification'; why:='exact_pending_checkout'; end if;
      end if;
    end if;
  end if;
  insert into bridge.decisions(receipt,state,reason,checkout,customer,orders) values(id,state_value,why,cid,uid,linked)
    on conflict(receipt) do update set state=excluded.state,reason=excluded.reason,
      checkout=coalesce(excluded.checkout,decisions.checkout),customer=coalesce(excluded.customer,decisions.customer),
      orders=case when excluded.checkout is null then decisions.orders else excluded.orders end,decided_at=clock_timestamp();
  update bridge.queue set finished=(why<>'checkout_not_visible' or tries>=4),lease=null,
    due=clock_timestamp()+interval '30 seconds' where receipt=id;
  insert into bridge.audit(event,detail) values('candidate_decision',id::text||' '||why);
  return state_value;
end $$;
-- Failure codes are generated here. No exception text or checkout data enters the audit.
create function defer_candidate(id uuid,token uuid) returns void language plpgsql security definer
set search_path=pg_catalog,bridge,pg_temp as $$
declare tries integer;
begin
  update bridge.queue set finished=attempts>=8,lease=null,
    due=clock_timestamp()+make_interval(secs=>least(300,5*(1<<least(attempts,6))))
    where receipt=id and lease=token and due>clock_timestamp() and not finished returning attempts into tries;
  if found then
    insert into bridge.audit(event,detail) values(case when tries>=8 then 'candidate_exhausted' else 'candidate_retry' end,id::text);
  end if;
end $$;
create function redrive_candidate(id uuid) returns void language plpgsql security definer
set search_path=pg_catalog,bridge,pg_temp as $$ begin
  update bridge.queue set lease=null,due='-infinity',finished=false,attempts=0 where receipt=id;
  if not found then raise exception 'Unknown receipt'; end if;
  insert into bridge.audit(event,detail) values('candidate_redrive',id::text);
end $$;
create function flag_receipt_conflict() returns trigger language plpgsql set search_path=pg_catalog,bridge,pg_temp as $$
begin
  perform bridge.redrive_candidate(new.receipt);
  update bridge.decisions set state='conflicting_evidence',reason='receipt_conflict',decided_at=clock_timestamp()
    where receipt=new.receipt;
  return new;
end $$;
create trigger candidate_conflict after insert on conflicts for each row execute function flag_receipt_conflict();
grant usage on schema bridge to bridge_match_local;
grant execute on function claim_candidates(integer),decide_candidate(uuid,uuid),defer_candidate(uuid,uuid) to bridge_match_local;
grant execute on function redrive_candidate(uuid) to bridge_admin_local;
commit;
