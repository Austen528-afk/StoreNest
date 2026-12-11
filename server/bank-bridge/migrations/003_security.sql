begin;
do $$ begin
 if current_database()<>'bridge_step4_dev' then raise exception 'Disposable database required'; end if;
end $$;
create role bridge_review_local nologin;
alter table bridge.audit add column actor name;
alter table bridge.audit alter column actor set default session_user;
alter table bridge.destination_identity add column version integer, add column verified_digest bytea, add column checked_until timestamptz;
-- Fixed field order, version tag and byte lengths. Whitespace and case are significant.
create function bridge.identity_v1(bank text,holder text,account text,branch text) returns bytea
language sql immutable strict set search_path=pg_catalog,pg_temp as $$
 select sha256(convert_to('StoreNest/Bridge/destination/v1','UTF8') ||
   (select string_agg(int4send(octet_length(convert_to(value,'UTF8')))||convert_to(value,'UTF8'),''::bytea order by n)
    from unnest(array[bank,holder,account,branch]) with ordinality f(value,n)));
$$;
revoke all on function bridge.identity_v1(text,text,text,text) from public;
-- An operator supplies a digest derived independently from the trusted checkout configuration.
create function bridge.approve_verified(expected bytea) returns uuid language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare a storenest_private.eft_receiving_destination%rowtype; d uuid;
begin
 select * into strict a from storenest_private.eft_receiving_destination where singleton for share;
 if expected is distinct from bridge.identity_v1(a.bank_name,a.account_holder,a.account_number,a.branch_code)
 then raise exception 'Destination verification failed'; end if;
 d:=bridge.approve_destination();
 perform bridge.bind_destination(d,sha256(convert_to(jsonb_build_array(a.bank_name,a.account_holder,a.account_number,a.branch_code)::text,'UTF8')));
 update bridge.destination_identity set version=1,verified_digest=expected,checked_until=clock_timestamp()+interval '30 days' where destination=d;
 insert into bridge.audit(event,detail) values('destination_v1_verified',d::text);
 return d;
end $$;
create function bridge.current_binding(d uuid) returns boolean language sql stable security definer
set search_path=pg_catalog,pg_temp as $$
 select exists(select from bridge.destination_identity i cross join storenest_private.eft_receiving_destination a
 where i.destination=d and i.version=1 and i.checked_until>statement_timestamp() and a.singleton and
 i.verified_digest=bridge.identity_v1(a.bank_name,a.account_holder,a.account_number,a.branch_code) and
 i.digest=sha256(convert_to(jsonb_build_array(a.bank_name,a.account_holder,a.account_number,a.branch_code)::text,'UTF8')));
$$;
revoke all on function bridge.approve_verified(bytea),bridge.current_binding(uuid) from public;
grant execute on function bridge.approve_verified(bytea) to bridge_admin_local;
grant execute on function bridge.current_binding(uuid) to bridge_owner;
revoke execute on function bridge.approve_destination(),bridge.bind_destination(uuid,bytea),bridge.redrive_candidate(uuid) from bridge_admin_local;

alter function bridge.checkout_projection(text,uuid) rename to checkout_projection_legacy;
revoke execute on function bridge.checkout_projection_legacy(text,uuid) from bridge_owner;
create function bridge.checkout_projection(ref text,dest uuid)
returns table(checkout uuid,customer uuid,orders uuid[],cents bigint,currency text,created timestamptz,
 expires timestamptz,bound boolean,eligible boolean,claimed boolean)
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
 select checkout,customer,orders,cents,currency,created,expires,p.bound and bridge.current_binding(dest),eligible,claimed
 from bridge.checkout_projection_legacy(ref,dest) p;
$$;
revoke all on function bridge.checkout_projection(text,uuid) from public;
grant execute on function bridge.checkout_projection(text,uuid) to bridge_owner;
set local role bridge_owner;
set local search_path=pg_catalog,bridge,pg_temp;
create function bridge.check_challenge_binding() returns trigger language plpgsql set search_path=pg_catalog,bridge,pg_temp as $$
begin
 if not bridge.current_binding((select destination from bridge.devices where id=new.device)) then
   raise exception 'Destination approval required'; end if;
 return new;
end $$;
create trigger require_current_destination before insert on bridge.challenges for each row execute function bridge.check_challenge_binding();
-- Key activation checks again because binding can expire between issue and redemption.
create trigger require_current_key_destination before insert on bridge.device_keys for each row execute function bridge.check_challenge_binding();
create function bridge.request_redrive(id uuid) returns text language plpgsql security definer
set search_path=pg_catalog,bridge,pg_temp as $$
declare q bridge.queue%rowtype; outcome text;
begin
 select * into q from bridge.queue where receipt=id for update;
 if not found then outcome:='unknown';
 elsif exists(select from bridge.evidence e join bridge.devices d on d.id=e.device where e.receipt=request_redrive.id and d.revoked_at is not null)
 then outcome:='revoked';
 elsif exists(select from bridge.conflicts where receipt=id) then outcome:='conflict';
 elsif not q.finished and (q.lease is not null and q.due>clock_timestamp() or q.due<=clock_timestamp())
 then outcome:='scheduled';
 else perform bridge.redrive_candidate(id); outcome:='scheduled'; end if;
 insert into bridge.audit(event,detail) values('operator_redrive',id::text||' '||outcome);
 return outcome;
end $$;
create function bridge.review_health() returns table(pending bigint,oldest_seconds bigint,conflicts bigint,exhausted bigint)
language sql stable security definer set search_path=pg_catalog,bridge,pg_temp as $$
 select count(*) filter(where not finished),
 coalesce(extract(epoch from now()-min(queued_at) filter(where not finished))::bigint,0),
 (select count(*) from bridge.conflicts),count(*) filter(where finished and attempts>=8)
 from bridge.queue;
$$;
-- Serialize candidate publication with revocation; keep receipts and previous decision audit.
create or replace function bridge.decide_candidate(id uuid,token uuid) returns text language plpgsql security definer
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
    where d.id=e.device and d.destination=e.destination and d.revoked_at is null and k.fingerprint=e.fingerprint and k.retired_at is null for share of d,k)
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
create function bridge.retire_candidates() returns trigger language plpgsql set search_path=pg_catalog,bridge,pg_temp as $$
begin
 update bridge.decisions c set state='review_required',reason='identity_review',decided_at=clock_timestamp()
 from bridge.evidence e where c.receipt=e.receipt and e.fingerprint=new.fingerprint
 and c.state='detected_awaiting_independent_verification';
 return new;
end $$;
create trigger retired_key_evidence after update of retired_at on bridge.device_keys for each row
 when (old.retired_at is null and new.retired_at is not null) execute function bridge.retire_candidates();
grant usage on schema bridge to bridge_review_local;
grant execute on function bridge.request_redrive(uuid),bridge.review_health() to bridge_review_local;
commit;
