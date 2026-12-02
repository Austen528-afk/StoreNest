-- Choosing a method does not record receipt. Only unpaid confirmations can be undone.
alter table public.service_booking_requests add column payment_received_at timestamptz
  check (payment_received_at is null or status in ('confirmed','completed'));

create function storenest_booking_private.undo_appointment_payment_method(p_booking_id uuid,p_version timestamptz,p_token uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
  update public.service_booking_requests
  set payment_method=null,status='awaiting_payment',updated_at=clock_timestamp()
  where id=p_booking_id and updated_at=p_version and appointment_time is not null
    and status='confirmed' and payment_method='pay_at_appointment' and payment_received_at is null
    and (customer_user_id=(select auth.uid()) or
         (customer_user_id is null and tracking_token=storenest_booking_private.guest_token_digest(p_token)));
  if not found then raise exception 'The payment method can no longer be changed. Review the latest booking details.'; end if;
end $$;

create function public.undo_appointment_payment_method(p_booking_id uuid,p_version timestamptz,p_token uuid default null)
returns void language sql security invoker set search_path='' as $$
  select storenest_booking_private.undo_appointment_payment_method(p_booking_id,p_version,p_token)
$$;

revoke all on function storenest_booking_private.undo_appointment_payment_method(uuid,timestamptz,uuid),
  public.undo_appointment_payment_method(uuid,timestamptz,uuid) from public;
grant execute on function storenest_booking_private.undo_appointment_payment_method(uuid,timestamptz,uuid),
  public.undo_appointment_payment_method(uuid,timestamptz,uuid) to anon, authenticated;
