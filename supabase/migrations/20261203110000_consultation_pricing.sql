alter table public.service_booking_requests
 add column consultation_total_zar numeric(12,2),
 add column consultation_deposit_zar numeric(12,2),
 add constraint consultation_pricing_check check (
   (consultation_total_zar is null and consultation_deposit_zar is null) or
   (is_consultation and consultation_total_zar is not null and consultation_deposit_zar is not null
    and consultation_total_zar >= 0 and consultation_deposit_zar between 0 and consultation_total_zar
    and consultation_total_zar < 10000000000));

-- Customers submit requests without owner-agreed terms. Existing column grants
-- already restrict direct UPDATE to the legacy status and timestamp columns.
create policy consultation_pricing_owner_only on public.service_booking_requests
 as restrictive for insert to anon, authenticated
 with check (consultation_total_zar is null and consultation_deposit_zar is null);

create function storenest_booking_private.save_consultation_pricing(
 p_id uuid, p_version timestamptz, p_total numeric, p_deposit numeric)
returns void language plpgsql security definer set search_path='' as $$
declare
 fixed_total numeric;
 booking public.service_booking_requests%rowtype;
begin
 select r.* into booking
 from public.service_booking_requests r join public.businesses b on b.id=r.business_id
 where r.id=p_id and r.is_consultation and b.owner_id=(select auth.uid())
 for update of r;
 if not found then raise exception 'Consultation unavailable.'; end if;
 if booking.updated_at is distinct from p_version then
  raise exception 'The booking has changed. Refresh before saving pricing.';
 end if;

 select case
  when i.price_range_min is null and i.price_range_max is null then nullif(i.price,0)
  when i.price_range_min=i.price_range_max then i.price_range_min
 end into fixed_total
 from public.business_items i where i.id=booking.item_id and i.business_id=booking.business_id
 for share of i;
 if not found then raise exception 'Service unavailable.'; end if;
 if fixed_total is not null and p_total is distinct from fixed_total then
  raise exception 'Use the fixed storefront price. Refresh the business dashboard if the price has changed.';
 end if;
 if p_total is null or p_deposit is null or not (p_total>=0 and p_total<10000000000)
    or not (p_deposit between 0 and p_total) or p_total<>round(p_total,2) or p_deposit<>round(p_deposit,2) then
  raise exception 'Enter valid ZAR amounts. The deposit cannot exceed the total service price.';
 end if;
 update public.service_booking_requests set consultation_total_zar=p_total,
  consultation_deposit_zar=p_deposit,updated_at=clock_timestamp() where id=booking.id;
end $$;

create function public.save_consultation_pricing(p_id uuid,p_version timestamptz,p_total numeric,p_deposit numeric)
returns void language sql security invoker set search_path='' as $$
 select storenest_booking_private.save_consultation_pricing(p_id,p_version,p_total,p_deposit)
$$;
revoke all on function storenest_booking_private.save_consultation_pricing(uuid,timestamptz,numeric,numeric),
 public.save_consultation_pricing(uuid,timestamptz,numeric,numeric) from public,anon,authenticated;
grant execute on function storenest_booking_private.save_consultation_pricing(uuid,timestamptz,numeric,numeric),
 public.save_consultation_pricing(uuid,timestamptz,numeric,numeric) to authenticated;
