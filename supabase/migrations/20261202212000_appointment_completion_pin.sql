alter table public.service_booking_requests drop constraint appointment_payment_method_check,
 add constraint appointment_payment_method_check check (
  (payment_method is null and status <> 'confirmed') or
  (payment_method is not distinct from 'pay_at_appointment' and appointment_time is not null
   and status in ('confirmed','completed'))
 );

-- Only active secrets are kept. They are never part of an inbox row or Realtime payload.
create table storenest_booking_private.appointment_pins (
 booking_id uuid primary key references public.service_booking_requests(id) on delete cascade,
 pin_value text not null unique check (pin_value ~ '^[0-9]{6}$'),
 failed_attempts integer not null default 0 check (failed_attempts between 0 and 5),
 locked_until timestamptz
);
alter table storenest_booking_private.appointment_pins enable row level security;
revoke all on storenest_booking_private.appointment_pins from public, anon, authenticated;

create function storenest_booking_private.issue_appointment_pin(p_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare bits bigint;
begin
 for attempt in 1..100 loop
  bits := ('x'||encode(extensions.gen_random_bytes(4),'hex'))::bit(32)::bigint;
  insert into storenest_booking_private.appointment_pins(booking_id,pin_value)
  values(p_id,(100000 + bits % 900000)::text)
  on conflict (pin_value) do nothing;
  if found then return; end if;
 end loop;
 raise exception 'Appointment PIN unavailable. Please try again.';
end $$;

create function storenest_booking_private.sync_appointment_pin()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.status='confirmed' then perform storenest_booking_private.issue_appointment_pin(new.id);
 elsif old.status='confirmed' then
  delete from storenest_booking_private.appointment_pins where booking_id=new.id;
 end if;
 return new;
end $$;
revoke all on function storenest_booking_private.issue_appointment_pin(uuid),
 storenest_booking_private.sync_appointment_pin() from public,anon,authenticated;
create trigger appointment_pin_status after update of status on public.service_booking_requests
 for each row when (old.status is distinct from new.status and new.appointment_time is not null)
 execute function storenest_booking_private.sync_appointment_pin();
do $$ declare booking uuid; begin
 for booking in select id from public.service_booking_requests where status='confirmed' and appointment_time is not null loop
  perform storenest_booking_private.issue_appointment_pin(booking);
 end loop;
end $$;

create function storenest_booking_private.read_appointment_pin(p_id uuid,p_token uuid)
returns text language sql stable security definer set search_path='' as $$
 select pin.pin_value from public.service_booking_requests r
 join storenest_booking_private.appointment_pins pin on pin.booking_id=r.id
 where r.id=p_id and r.status='confirmed' and
 (r.customer_user_id=(select auth.uid()) or
  (r.customer_user_id is null and r.tracking_token=storenest_booking_private.guest_token_digest(p_token)))
$$;
create function public.read_appointment_pin(p_id uuid,p_token uuid default null)
returns text language sql stable security invoker set search_path='' as $$
 select storenest_booking_private.read_appointment_pin(p_id,p_token)
$$;

create function storenest_booking_private.verify_appointment_pin(p_id uuid,p_pin text)
returns text language plpgsql security definer set search_path='' as $$
declare secret storenest_booking_private.appointment_pins%rowtype;
begin
 perform 1 from public.service_booking_requests r join public.businesses b on b.id=r.business_id
 where r.id=p_id and r.status='confirmed' and r.appointment_time is not null and b.owner_id=(select auth.uid())
 for update of r;
 if not found then raise exception 'Confirmed appointment unavailable.'; end if;
 select * into strict secret from storenest_booking_private.appointment_pins where booking_id=p_id for update;
 if secret.locked_until>clock_timestamp() then return 'locked'; end if;
 if btrim(p_pin)=secret.pin_value then
  -- The status trigger consumes the PIN in this transaction.
  update public.service_booking_requests set status='completed',updated_at=clock_timestamp() where id=p_id;
  return 'completed';
 end if;
 secret.failed_attempts:=case when secret.locked_until is not null then 1 else secret.failed_attempts+1 end;
 update storenest_booking_private.appointment_pins set failed_attempts=secret.failed_attempts,
  locked_until=case when secret.failed_attempts>=5 then clock_timestamp()+interval '15 minutes' end where booking_id=p_id;
 return case when secret.failed_attempts>=5 then 'locked' else 'incorrect' end;
end $$;
create function public.verify_appointment_pin(p_id uuid,p_pin text)
returns text language sql security invoker set search_path='' as $$
 select storenest_booking_private.verify_appointment_pin(p_id,p_pin)
$$;

revoke all on function storenest_booking_private.read_appointment_pin(uuid,uuid),public.read_appointment_pin(uuid,uuid),
 storenest_booking_private.verify_appointment_pin(uuid,text),public.verify_appointment_pin(uuid,text) from public,anon,authenticated;
grant execute on function storenest_booking_private.read_appointment_pin(uuid,uuid),public.read_appointment_pin(uuid,uuid) to anon,authenticated;
grant execute on function storenest_booking_private.verify_appointment_pin(uuid,text),public.verify_appointment_pin(uuid,text) to authenticated;
