-- Retain the existing authenticated RPC and its grants. A missing time identifies
-- a date-only request even if the storefront has since reclassified the service.
create or replace function storenest_booking_private.edit_pending_appointment(
  p_booking_id uuid, p_version timestamptz, p_date date, p_time time, p_notes text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  booking public.service_booking_requests%rowtype;
  requirements text := coalesce(btrim(p_notes),'');
  local_now timestamp := clock_timestamp() at time zone 'Africa/Johannesburg';
begin
  select * into booking from public.service_booking_requests
  where id = p_booking_id and customer_user_id = (select auth.uid())
    and status in ('pending','awaiting_payment') and updated_at = p_version
  for update;
  if not found then
    raise exception 'This booking is no longer available to edit. Reopen it to review the latest details.';
  end if;
  if (booking.appointment_time is null) <> (p_time is null) then
    raise exception 'Keep the original booking type.';
  end if;
  if p_date is null or not isfinite(p_date) or p_date < local_now::date
     or (p_time is not null and (p_time >= time '24:00' or p_date + p_time <= local_now)) then
    raise exception 'Choose an available date in the future, or a valid time today.';
  end if;
  if char_length(requirements) > 1500 then
    raise exception 'Keep booking requirements within 1,500 characters.';
  end if;
  if (p_date,p_time,requirements) is not distinct from
     (booking.event_date,booking.appointment_time,booking.notes) then return; end if;
  update public.service_booking_requests
  set event_date=p_date, appointment_time=p_time, notes=requirements,
      status='pending', updated_at=clock_timestamp()
  where id=booking.id;
end $$;
