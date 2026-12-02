alter table public.service_booking_requests add column payment_received_zar numeric(12,2)
 check (payment_received_zar is null or (payment_received_zar > 0 and payment_received_zar < 10000000000
 and payment_received_at is not null and appointment_time is not null
 and payment_method is not distinct from 'pay_at_appointment' and status in ('confirmed','completed')));

create function storenest_booking_private.confirm_appointment_payment(p_id uuid,p_amount numeric,p_version timestamptz)
returns void language plpgsql security definer set search_path='' as $$
begin
 if p_amount is null or not (p_amount>0 and p_amount<10000000000) or p_amount<>round(p_amount,2) then
  raise exception 'Enter the amount received in ZAR, with up to two decimal places.';
 end if;
 update public.service_booking_requests r
 set payment_received_zar=p_amount,payment_received_at=clock_timestamp(),updated_at=clock_timestamp()
 from public.businesses b where b.id=r.business_id and b.owner_id=(select auth.uid()) and r.id=p_id
 and r.appointment_time is not null and r.status in ('confirmed','completed') and r.payment_method='pay_at_appointment'
 and r.payment_received_at is null and r.updated_at=p_version;
 if not found then raise exception 'Payment could not be recorded. Refresh the booking and check its payment status.';end if;
end $$;
create function public.confirm_appointment_payment(p_id uuid,p_amount numeric,p_version timestamptz)
returns void language sql security invoker set search_path='' as $$
 select storenest_booking_private.confirm_appointment_payment(p_id,p_amount,p_version)
$$;
revoke all on function public.confirm_appointment_payment(uuid,numeric,timestamptz),
 storenest_booking_private.confirm_appointment_payment(uuid,numeric,timestamptz) from public,anon,authenticated;
grant execute on function public.confirm_appointment_payment(uuid,numeric,timestamptz),
 storenest_booking_private.confirm_appointment_payment(uuid,numeric,timestamptz) to authenticated;

-- Extend token-based tracking while keeping the existing API for installed clients.
create function storenest_booking_private.booking_progress_v3(p_booking_id uuid,p_tracking_token uuid)
returns table(booking_status text,business_name text,service_name text,event_date date,appointment_time time,
 appointment_note text,created_at timestamptz,updated_at timestamptz,payment_received_at timestamptz,payment_received_zar numeric)
language sql stable security definer set search_path='' as $$
 select p.*,r.payment_received_at,r.payment_received_zar
 from storenest_booking_private.booking_progress_v2(p_booking_id,p_tracking_token) p
 join public.service_booking_requests r on r.id=p_booking_id
$$;
create function public.get_service_booking_progress_v3(p_booking_id uuid,p_tracking_token uuid)
returns table(booking_status text,business_name text,service_name text,event_date date,appointment_time time,
 appointment_note text,created_at timestamptz,updated_at timestamptz,payment_received_at timestamptz,payment_received_zar numeric)
language sql stable security invoker set search_path='' as $$
 select * from storenest_booking_private.booking_progress_v3(p_booking_id,p_tracking_token)
$$;
revoke all on function public.get_service_booking_progress_v3(uuid,uuid),storenest_booking_private.booking_progress_v3(uuid,uuid) from public;
grant execute on function public.get_service_booking_progress_v3(uuid,uuid),storenest_booking_private.booking_progress_v3(uuid,uuid) to anon,authenticated;
