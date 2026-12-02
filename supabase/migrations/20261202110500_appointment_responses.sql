alter table public.service_booking_requests
  add column appointment_note text check (char_length(appointment_note) <= 500),
  drop constraint service_booking_requests_status_check,
  add constraint service_booking_requests_status_check check (
    status in ('pending','accepted','declined','completed') or
    (appointment_time is not null and status in ('alternative_proposed','awaiting_payment','cancelled'))
  );

-- Keep ordinary service updates and completion of already accepted legacy appointments.
-- New appointment decisions go through the versioned response operation below.
create policy appointment_responses_use_rpc on public.service_booking_requests
  as restrictive for update to authenticated
  using (appointment_time is null or status = 'accepted')
  with check (appointment_time is null or status = 'completed');

-- Owners can read their inbox rows. Keep the guest's bearer credential off those rows.
create function storenest_booking_private.guest_token_digest(token uuid)
returns uuid language sql immutable strict set search_path='' as $$
  select substr(encode(sha256(uuid_send(token)), 'hex'),1,32)::uuid
$$;
create function storenest_booking_private.prepare_appointment_tracking()
returns trigger language plpgsql set search_path='' as $$
begin
  if new.appointment_time is not null and new.customer_user_id is null then
    new.tracking_token := storenest_booking_private.guest_token_digest(new.tracking_token);
  end if;
  new.appointment_note := null;
  return new;
end $$;
create trigger prepare_appointment_tracking before insert on public.service_booking_requests
for each row execute function storenest_booking_private.prepare_appointment_tracking();
update public.service_booking_requests
set tracking_token=storenest_booking_private.guest_token_digest(tracking_token)
where appointment_time is not null and customer_user_id is null and tracking_token is not null;

-- Keep the original read API working for older tracking clients.
create or replace function storenest_booking_private.lookup_progress(p_booking_id uuid,p_tracking_token uuid)
returns table(booking_id uuid,booking_status text,business_name text,service_name text,event_date date,created_at timestamptz,updated_at timestamptz)
language sql stable security definer set search_path='' as $$
  select r.id,r.status,b.name,i.name,r.event_date,r.created_at,r.updated_at
  from public.service_booking_requests r join public.businesses b on b.id=r.business_id
  join public.business_items i on i.id=r.item_id
  where r.id=p_booking_id and r.tracking_token=case when r.appointment_time is not null and r.customer_user_id is null
    then storenest_booking_private.guest_token_digest(p_tracking_token) else p_tracking_token end
$$;

create function storenest_booking_private.booking_progress_v2(p_booking_id uuid,p_tracking_token uuid)
returns table(booking_status text,business_name text,service_name text,event_date date,appointment_time time,appointment_note text,created_at timestamptz,updated_at timestamptz)
language sql stable security definer set search_path='' as $$
  select p.booking_status,p.business_name,p.service_name,p.event_date,r.appointment_time,r.appointment_note,p.created_at,p.updated_at
  from storenest_booking_private.lookup_progress(p_booking_id,p_tracking_token) p
  join public.service_booking_requests r on r.id=p.booking_id
$$;
create function public.get_service_booking_progress_v2(p_booking_id uuid,p_tracking_token uuid)
returns table(booking_status text,business_name text,service_name text,event_date date,appointment_time time,appointment_note text,created_at timestamptz,updated_at timestamptz)
language sql stable set search_path='' as $$
  select * from storenest_booking_private.booking_progress_v2(p_booking_id,p_tracking_token)
$$;

create function storenest_booking_private.respond_appointment(
 p_booking_id uuid,p_version timestamptz,p_action text,p_token uuid,p_date date,p_time time,p_note text
) returns void language plpgsql security definer set search_path='' as $$
declare
 r public.service_booking_requests%rowtype;
 next_status text;
 owner_action boolean := p_action in ('approve','offer','decline');
 new_slot boolean := p_action in ('offer','counter');
begin
 select * into r from public.service_booking_requests where id=p_booking_id for update;
 if not found or r.appointment_time is null then raise exception 'Appointment unavailable'; end if;
 if owner_action then
   if not exists(select from public.businesses b where b.id=r.business_id and b.owner_id=auth.uid())
     then raise exception 'Appointment unavailable'; end if;
 elsif p_action in ('accept','counter','cancel') then
   if not coalesce(r.customer_user_id=auth.uid() or (r.customer_user_id is null and
     r.tracking_token=storenest_booking_private.guest_token_digest(p_token)),false)
     then raise exception 'Appointment unavailable'; end if;
 else raise exception 'Unknown appointment action';
 end if;
 if r.updated_at is distinct from p_version or r.status <> (case when owner_action then 'pending' else 'alternative_proposed' end)
   then raise exception 'This appointment has changed. Refresh and review the latest time.'; end if;
 if new_slot then
   if p_date is null or not isfinite(p_date) or p_time is null or p_time>=time '24:00'
      or (p_date,p_time)=(r.event_date,r.appointment_time)
      then raise exception 'Choose a different appointment date or time.'; end if;
   r.event_date:=p_date; r.appointment_time:=p_time;
 end if;
 if p_action not in ('cancel','decline') and
    (r.event_date+r.appointment_time) at time zone 'Africa/Johannesburg' <= clock_timestamp()
    then raise exception 'Choose a future appointment time.'; end if;
 next_status:=case p_action when 'offer' then 'alternative_proposed' when 'counter' then 'pending'
   when 'cancel' then 'cancelled' when 'decline' then 'declined' else 'awaiting_payment' end;
 update public.service_booking_requests set event_date=r.event_date,appointment_time=r.appointment_time,
   appointment_note=case when p_action='offer' then nullif(btrim(p_note),'') when p_action='counter' then null else r.appointment_note end,
   status=next_status,updated_at=clock_timestamp() where id=r.id;
end $$;
create function public.respond_appointment(
 p_booking_id uuid,p_version timestamptz,p_action text,p_token uuid default null,p_date date default null,p_time time default null,p_note text default null
) returns void language sql set search_path='' as $$
 select storenest_booking_private.respond_appointment(p_booking_id,p_version,p_action,p_token,p_date,p_time,p_note)
$$;
revoke all on function storenest_booking_private.booking_progress_v2(uuid,uuid), public.get_service_booking_progress_v2(uuid,uuid),
 storenest_booking_private.respond_appointment(uuid,timestamptz,text,uuid,date,time,text),public.respond_appointment(uuid,timestamptz,text,uuid,date,time,text) from public;
grant execute on function storenest_booking_private.booking_progress_v2(uuid,uuid), public.get_service_booking_progress_v2(uuid,uuid),
 storenest_booking_private.respond_appointment(uuid,timestamptz,text,uuid,date,time,text),public.respond_appointment(uuid,timestamptz,text,uuid,date,time,text) to anon,authenticated;
