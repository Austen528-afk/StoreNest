-- Snapshot the section choice at submission so later catalogue edits do not
-- change a booking's workflow. Existing untimed requests retain legacy handling.
alter table public.service_booking_requests add column is_consultation boolean not null default false;

alter table public.service_booking_requests
 drop constraint service_booking_requests_status_check,
 add constraint service_booking_requests_status_check check (
  status in ('pending','accepted','declined','completed') or
  ((appointment_time is not null or is_consultation) and status in ('alternative_proposed','awaiting_payment','confirmed','cancelled'))),
 drop constraint appointment_payment_method_check,
 add constraint appointment_payment_method_check check (
  (payment_method is null and status <> 'confirmed') or
  (payment_method is not distinct from 'pay_at_appointment' and (appointment_time is not null or is_consultation)
   and status in ('confirmed','completed')));

alter policy appointment_responses_use_rpc on public.service_booking_requests
 using ((appointment_time is null and not is_consultation) or status='accepted')
 with check ((appointment_time is null and not is_consultation) or status='completed');

drop trigger appointment_pin_status on public.service_booking_requests;
create trigger appointment_pin_status after update of status on public.service_booking_requests
 for each row when (old.status is distinct from new.status and (new.appointment_time is not null or new.is_consultation))
 execute function storenest_booking_private.sync_appointment_pin();

CREATE OR REPLACE FUNCTION storenest_booking_private.prepare_appointment_tracking()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare section_kind text;
begin
  select c.section_item_type into section_kind
  from public.business_items i join public.business_categories c on c.id=i.category_id and c.business_id=i.business_id
  where i.id=new.item_id and i.business_id=new.business_id;
  new.is_consultation := coalesce(section_kind='consultation',false);
  if section_kind='appointment' and new.appointment_time is null then
    raise exception 'Choose an appointment time.';
  elsif new.is_consultation and new.appointment_time is not null then
    raise exception 'Consultations use an event date only.';
  end if;
  if (new.appointment_time is not null or new.is_consultation) and new.customer_user_id is null then
    new.tracking_token := storenest_booking_private.guest_token_digest(new.tracking_token);
  end if;
  new.appointment_note := null;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION storenest_booking_private.lookup_progress(p_booking_id uuid, p_tracking_token uuid)
 RETURNS TABLE(booking_id uuid, booking_status text, business_name text, service_name text, event_date date, created_at timestamp with time zone, updated_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select r.id,r.status,b.name,i.name,r.event_date,r.created_at,r.updated_at
  from public.service_booking_requests r join public.businesses b on b.id=r.business_id
  join public.business_items i on i.id=r.item_id
  where r.id=p_booking_id and r.tracking_token=case when (r.appointment_time is not null or r.is_consultation) and r.customer_user_id is null
    then storenest_booking_private.guest_token_digest(p_tracking_token) else p_tracking_token end
$function$;

CREATE OR REPLACE FUNCTION storenest_booking_private.respond_appointment(p_booking_id uuid, p_version timestamp with time zone, p_action text, p_token uuid, p_date date, p_time time without time zone, p_note text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 r public.service_booking_requests%rowtype;
 next_status text;
 owner_action boolean := p_action in ('approve','offer','decline');
 new_slot boolean := p_action in ('offer','counter');
begin
 select * into r from public.service_booking_requests where id=p_booking_id for update;
 if not found or (r.appointment_time is null and not r.is_consultation) then raise exception 'Appointment unavailable'; end if;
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
   if p_date is null or not isfinite(p_date) or (p_time is null) <> r.is_consultation or p_time>=time '24:00'
      or (p_date,p_time) is not distinct from (r.event_date,r.appointment_time)
      then raise exception 'Choose a different appointment date or time.'; end if;
   r.event_date:=p_date; r.appointment_time:=p_time;
 end if;
 if p_action not in ('cancel','decline') and
    ((r.is_consultation and r.event_date < (clock_timestamp() at time zone 'Africa/Johannesburg')::date) or
     (r.event_date+r.appointment_time) at time zone 'Africa/Johannesburg' <= clock_timestamp())
    then raise exception 'Choose a future appointment time.'; end if;
 next_status:=case p_action when 'offer' then 'alternative_proposed' when 'counter' then 'pending'
   when 'cancel' then 'cancelled' when 'decline' then 'declined' else 'awaiting_payment' end;
 update public.service_booking_requests set event_date=r.event_date,appointment_time=r.appointment_time,
   appointment_note=case when p_action='offer' then nullif(btrim(p_note),'') when p_action='counter' then null else r.appointment_note end,
   status=next_status,updated_at=clock_timestamp() where id=r.id;
end $function$;

CREATE OR REPLACE FUNCTION storenest_booking_private.confirm_pay_at_appointment(p_booking_id uuid, p_version timestamp with time zone, p_token uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare booking public.service_booking_requests%rowtype;
begin
  select * into booking from public.service_booking_requests
  where id=p_booking_id and (appointment_time is not null or is_consultation) and
    (customer_user_id=(select auth.uid()) or
     (customer_user_id is null and tracking_token=storenest_booking_private.guest_token_digest(p_token)))
  for update;
  if not found then raise exception 'Appointment unavailable.'; end if;
  if booking.status='confirmed' then return; end if;
  if booking.status<>'awaiting_payment' or booking.updated_at is distinct from p_version then
    raise exception 'This appointment has changed. Review the latest details before confirming.';
  end if;
  update public.service_booking_requests
  set status='confirmed',payment_method='pay_at_appointment',updated_at=clock_timestamp()
  where id=booking.id;
end $function$;

CREATE OR REPLACE FUNCTION storenest_booking_private.undo_appointment_payment_method(p_booking_id uuid, p_version timestamp with time zone, p_token uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  update public.service_booking_requests
  set payment_method=null,status='awaiting_payment',updated_at=clock_timestamp()
  where id=p_booking_id and updated_at=p_version and (appointment_time is not null or is_consultation)
    and status='confirmed' and payment_method='pay_at_appointment' and payment_received_at is null
    and (customer_user_id=(select auth.uid()) or
         (customer_user_id is null and tracking_token=storenest_booking_private.guest_token_digest(p_token)));
  if not found then raise exception 'The payment method can no longer be changed. Review the latest booking details.'; end if;
end $function$;

CREATE OR REPLACE FUNCTION storenest_booking_private.verify_appointment_pin(p_id uuid, p_pin text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare secret storenest_booking_private.appointment_pins%rowtype;
begin
 perform 1 from public.service_booking_requests r join public.businesses b on b.id=r.business_id
 where r.id=p_id and r.status='confirmed' and (r.appointment_time is not null or r.is_consultation) and b.owner_id=(select auth.uid())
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
end $function$;

