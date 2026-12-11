-- Deliberately corrupt fixtures only inside a rolled-back transaction. Never
-- bypass production constraints to make the real worker accept a candidate.
begin;
do $$ declare r text:='bridge_match_local'; begin
 assert not exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where n.nspname in ('bridge','public','private','storenest_private') and relkind='r'
   and has_table_privilege(r,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE'));
 assert not has_schema_privilege(r,'storenest_private','USAGE');
 assert not has_function_privilege(r,'storenest_private.match_development_credit(text,text)','EXECUTE');
 assert not has_function_privilege(r,'public.ingest_dev_eft_event(text,bigint,text)','EXECUTE');
 assert not has_function_privilege(r,'bridge.checkout_projection(text,uuid)','EXECUTE');
 assert not has_function_privilege(r,'bridge.redrive_candidate(uuid)','EXECUTE');
end $$;
set local role bridge_match_local;
do $$ begin
 begin update public.storefront_orders set payment_status='paid' where false;
 raise exception 'Financial write allowed'; exception when insufficient_privilege then null; end;
 begin perform public.ingest_dev_eft_event('{}',0,''); raise exception 'EFT ingest allowed';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
create function pg_temp.check_decision(id uuid,wanted text) returns void language plpgsql as $$
declare job record; actual text; begin
 perform bridge.redrive_candidate(id);
 select * into strict job from bridge.claim_candidates(1);
 assert job.id=id;
 actual:=bridge.decide_candidate(job.id,job.token);
 assert actual=wanted,format('Expected %s, got %s (%s)',wanted,actual,(select reason from bridge.decisions where receipt=id));
 assert bridge.decide_candidate(job.id,job.token)='stale_lease';
end $$;
do $$ declare
 p storenest_private.expected_eft_payments%rowtype; d uuid; dev uuid:=gen_random_uuid(); k text;
 rec uuid; other uuid; old_job record; new_job record; snap timestamptz:=clock_timestamp();
 detected constant text:='detected_awaiting_independent_verification';
begin
 select * into strict p from storenest_private.expected_eft_payments;
 d:=bridge.approve_verified(bridge.identity_v1('TEST','TEST','TEST ONLY','TEST'));
 insert into bridge.devices values(dev,d,null);
 k:=encode(sha256('synthetic-fixture'::bytea),'hex');
 insert into bridge.device_keys values(k,dev,'synthetic-fixture'::bytea,null);
 insert into bridge.evidence(device,evidence_id,destination,fingerprint,digest,amount_cents,reference,posted_at,captured_at)
 values(dev,gen_random_uuid(),d,k,repeat('0',64),3500,p.reference,
 to_char(snap at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),to_char(snap at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) returning receipt into rec;
 insert into bridge.queue(receipt) values(rec);
 update bridge.destination_identity set checked_until=now()-interval '1 minute' where destination=d;
 select * into strict old_job from bridge.claim_candidates(1);
 assert not exists(select from bridge.claim_candidates(1));
 update bridge.queue set due=now()-interval '1 second' where receipt=rec;
 select * into strict new_job from bridge.claim_candidates(1);
 assert old_job.token<>new_job.token and bridge.decide_candidate(rec,old_job.token)='stale_lease';
 assert bridge.decide_candidate(rec,new_job.token)='review_required';
 update bridge.destination_identity set checked_until=now()+interval '1 day' where destination=d;
 perform pg_temp.check_decision(rec,detected);
 assert (select customer=p.customer_id and cardinality(orders)=2 from bridge.decisions where receipt=rec);
 update bridge.evidence set reference=null where receipt=rec;
 perform pg_temp.check_decision(rec,'review_required');
 begin update bridge.evidence set reference=lower(p.reference) where receipt=rec;
 raise exception 'Lowercase reference accepted'; exception when check_violation then null; end;
 begin update bridge.evidence set reference='invalid' where receipt=rec;
 raise exception 'Malformed reference accepted'; exception when check_violation then null; end;
 update bridge.evidence set reference='SNFFFFFFFFFFFFFE' where receipt=rec;
 perform pg_temp.check_decision(rec,'review_required');
 assert (select reason='checkout_not_visible' from bridge.decisions where receipt=rec);
 update bridge.evidence set reference=p.reference,amount_cents=3499 where receipt=rec;
 perform pg_temp.check_decision(rec,'not_eligible');
 update bridge.evidence set amount_cents=3500 where receipt=rec;
 update storenest_private.expected_eft_payments set customer_id='00000000-0000-4000-8000-000000000102' where id=p.id;
 perform pg_temp.check_decision(rec,'review_required');
 update storenest_private.expected_eft_payments set customer_id=p.customer_id where id=p.id;
 update storenest_private.expected_eft_payments set created_at=snap-interval '2 hours',expires_at=snap-interval '1 hour' where id=p.id;
 perform pg_temp.check_decision(rec,'review_required');
 update storenest_private.expected_eft_payments set created_at=p.created_at,expires_at=p.expires_at where id=p.id;
 -- Paid/cancelled orders cannot be mutated in the actual EFT schema. Link a
 -- preexisting paid historical order to exercise eligibility without unfreezing it.
 update storenest_private.eft_payment_orders set order_id='00000000-0000-0000-0000-000000009103'
 where order_id=(select min(order_id::text)::uuid from storenest_private.eft_payment_orders where payment_id=p.id);
 perform pg_temp.check_decision(rec,'review_required');
 update storenest_private.eft_payment_orders set order_id=(select id from public.storefront_orders o where payment_method='eft'
 and not exists(select from storenest_private.eft_payment_orders l where l.order_id=o.id))
 where order_id='00000000-0000-0000-0000-000000009103';
 -- A cancelled order is likewise ineligible. This is a cash-only historical
 -- fixture in this rolled-back test; frozen EFT orders are never updated.
 update public.storefront_orders set status='cancelled' where id='00000000-0000-0000-0000-000000009104';
 update storenest_private.eft_payment_orders set order_id='00000000-0000-0000-0000-000000009104'
 where order_id=(select min(order_id::text)::uuid from storenest_private.eft_payment_orders where payment_id=p.id);
 perform pg_temp.check_decision(rec,'review_required');
 update storenest_private.eft_payment_orders set order_id=(select id from public.storefront_orders o where payment_method='eft'
 and not exists(select from storenest_private.eft_payment_orders l where l.order_id=o.id))
 where order_id='00000000-0000-0000-0000-000000009104';
 -- Exercise the ambiguity guard beyond the checkout schema's unique reference constraint.
 alter table storenest_private.expected_eft_payments drop constraint expected_eft_payments_reference_key;
 insert into public.customer_profiles(user_id,profile_name,place)
 values ('00000000-0000-4000-8000-000000000102','Second fixture shopper','Local test');
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000102',true);
 perform public.open_expected_eft_checkout(p.basket,'0000000000',null);
 select id into strict other from storenest_private.expected_eft_payments where id<>p.id;
 update storenest_private.expected_eft_payments set reference=p.reference,created_at=p.created_at where id=other;
 assert (select count(*)=2 from bridge.checkout_projection(p.reference,d) where eligible and bound);
 perform pg_temp.check_decision(rec,'review_required');
 assert (select reason='ambiguous_reference' from bridge.decisions where receipt=rec);
 update storenest_private.expected_eft_payments set reference='SNFFFFFFFFFFFFFD' where id=other;
 update bridge.evidence set received_at=snap+interval '20 minutes' where receipt=rec;
 perform pg_temp.check_decision(rec,detected);
 update bridge.device_keys set retired_at=snap where fingerprint=k;
 assert (select state='review_required' and reason='identity_review' from bridge.decisions where receipt=rec);
 perform pg_temp.check_decision(rec,'review_required');
 assert (select count(*)=1 from bridge.evidence where receipt=rec);
 -- Restore the rolled-back fixture for the separate revocation and conflict cases.
 update bridge.device_keys set retired_at=null where fingerprint=k;
 update bridge.devices set revoked_at=snap where id=dev;
 perform pg_temp.check_decision(rec,'review_required');
 update bridge.devices set revoked_at=null where id=dev;
 perform pg_temp.check_decision(rec,detected);
 insert into bridge.evidence(device,evidence_id,destination,fingerprint,digest,amount_cents,reference,posted_at,captured_at)
 select device,gen_random_uuid(),destination,fingerprint,digest,amount_cents,reference,posted_at,captured_at
 from bridge.evidence where receipt=rec returning receipt into other;
 insert into bridge.queue(receipt) values(other);
 perform pg_temp.check_decision(other,'conflicting_evidence');
 assert (select count(*)=2 from bridge.decisions where checkout=p.id and state='conflicting_evidence');
 insert into bridge.conflicts values(rec,repeat('f',64));
 assert (select reason='receipt_conflict' from bridge.decisions where receipt=rec);
end $$;
rollback;
