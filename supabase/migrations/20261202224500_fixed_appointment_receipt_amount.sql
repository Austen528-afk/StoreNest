-- Use the existing fixed storefront service price for appointment receipts.
-- Neither business owners nor browser clients can supply an arbitrary amount.
-- Variable/quote-based prices require an agreed fixed amount; no guesses are recorded.
create or replace function storenest_booking_private.confirm_appointment_payment(
 p_id uuid,p_amount numeric,p_version timestamptz)
returns void language plpgsql security definer set search_path='' as $$
declare
 v_fixed_price numeric;
begin
 if p_amount is null or not (p_amount>0 and p_amount<10000000000)
    or p_amount<>round(p_amount,2) then
  raise exception 'Invalid appointment payment amount.';
 end if;
 select case
   when (i.price_range_min is null and i.price_range_max is null) then i.price
   when i.price_range_min is not null and i.price_range_max is not null
        and i.price_range_min=i.price_range_max then i.price_range_min
   else null
  end into v_fixed_price
 from public.service_booking_requests r
 join public.businesses b on b.id=r.business_id
 join public.business_items i on i.id=r.item_id and i.business_id=r.business_id
 where r.id=p_id and b.owner_id=(select auth.uid())
   and r.appointment_time is not null
   and r.status in ('confirmed','completed')
   and r.payment_method='pay_at_appointment'
   and r.payment_received_at is null and r.updated_at=p_version
   and coalesce(i.booking_fee,0)=0
   and coalesce(i.booking_fee_min,0)=0
   and coalesce(i.booking_fee_max,0)=0
 for share of i;
 if not found then
  raise exception 'Payment could not be recorded. Refresh the booking and check its payment status.';
 end if;
 if v_fixed_price is null or v_fixed_price<=0 or v_fixed_price>=10000000000
    or v_fixed_price<>round(v_fixed_price,2) then
  raise exception 'A single fixed service price is required before payment can be confirmed.';
 end if;
 if p_amount<>v_fixed_price then
  raise exception 'The service price has changed. Refresh the booking before confirming payment.';
 end if;
 update public.service_booking_requests r
 set payment_received_zar=v_fixed_price,payment_received_at=clock_timestamp(),updated_at=clock_timestamp()
 from public.businesses b
 where b.id=r.business_id and b.owner_id=(select auth.uid()) and r.id=p_id
  and r.appointment_time is not null and r.status in ('confirmed','completed')
  and r.payment_method='pay_at_appointment' and r.payment_received_at is null and r.updated_at=p_version;
 if not found then
  raise exception 'Payment could not be recorded. Refresh the booking and check its payment status.';
 end if;
end $$;
revoke all on function storenest_booking_private.confirm_appointment_payment(uuid,numeric,timestamptz)
 from public,anon,authenticated;
grant execute on function storenest_booking_private.confirm_appointment_payment(uuid,numeric,timestamptz)
 to authenticated;
