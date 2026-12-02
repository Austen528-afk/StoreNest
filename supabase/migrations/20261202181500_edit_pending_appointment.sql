-- Use the same revision as business responses so an edit and a decision cannot overwrite each other.
create function storenest_booking_private.edit_pending_appointment(
  p_booking_id uuid, p_version timestamptz, p_date date, p_time time, p_notes text
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_date is null or not isfinite(p_date) or p_time is null or p_time >= time '24:00'
    or (p_date + p_time) at time zone 'Africa/Johannesburg' <= clock_timestamp() then
    raise exception 'Choose a future appointment date and time.';
  end if;
  if char_length(p_notes) > 1500 then
    raise exception 'Keep appointment requirements within 1,500 characters.';
  end if;
  update public.service_booking_requests
  set event_date = p_date, appointment_time = p_time, notes = coalesce(btrim(p_notes),''),
      updated_at = clock_timestamp()
  where id = p_booking_id and customer_user_id = (select auth.uid())
    and status = 'pending' and appointment_time is not null and updated_at = p_version;
  if not found then
    raise exception 'This booking is no longer available to edit. Reopen it to review the latest details.';
  end if;
end $$;

create function public.edit_pending_appointment(
  p_booking_id uuid, p_version timestamptz, p_date date, p_time time, p_notes text
) returns void language sql security invoker set search_path = '' as $$
  select storenest_booking_private.edit_pending_appointment(p_booking_id,p_version,p_date,p_time,p_notes)
$$;

revoke all on function storenest_booking_private.edit_pending_appointment(uuid,timestamptz,date,time,text),
  public.edit_pending_appointment(uuid,timestamptz,date,time,text) from public, anon;
grant execute on function storenest_booking_private.edit_pending_appointment(uuid,timestamptz,date,time,text),
  public.edit_pending_appointment(uuid,timestamptz,date,time,text) to authenticated;
