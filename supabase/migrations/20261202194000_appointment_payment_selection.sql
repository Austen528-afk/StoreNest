alter table public.service_booking_requests
  add column payment_method text,
  drop constraint service_booking_requests_status_check,
  add constraint service_booking_requests_status_check check (
    status in ('pending','accepted','declined','completed') or
    (appointment_time is not null and status in ('alternative_proposed','awaiting_payment','confirmed','cancelled'))
  ),
  add constraint appointment_payment_method_check check (
    (payment_method is null and status <> 'confirmed') or
    (payment_method is not distinct from 'pay_at_appointment' and status = 'confirmed')
  );

create function storenest_booking_private.confirm_pay_at_appointment(p_booking_id uuid,p_version timestamptz,p_token uuid)
returns void language plpgsql security definer set search_path='' as $$
declare booking public.service_booking_requests%rowtype;
begin
  select * into booking from public.service_booking_requests
  where id=p_booking_id and appointment_time is not null and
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
end $$;

create function public.confirm_pay_at_appointment(p_booking_id uuid,p_version timestamptz,p_token uuid default null)
returns void language sql security invoker set search_path='' as $$
  select storenest_booking_private.confirm_pay_at_appointment(p_booking_id,p_version,p_token)
$$;
revoke all on function storenest_booking_private.confirm_pay_at_appointment(uuid,timestamptz,uuid),
  public.confirm_pay_at_appointment(uuid,timestamptz,uuid) from public;
grant execute on function storenest_booking_private.confirm_pay_at_appointment(uuid,timestamptz,uuid),
  public.confirm_pay_at_appointment(uuid,timestamptz,uuid) to anon,authenticated;
