-- Roll back all fixture records after verifying consultation-only owner pricing.
begin;
do $spec$
declare owner_user uuid:=gen_random_uuid(); other_user uuid:=gen_random_uuid();
 b uuid:=gen_random_uuid(); section uuid; item uuid; booking uuid; v timestamptz; original_version timestamptz;
 scenario text; expected numeric; saved public.service_booking_requests%rowtype;
begin
 insert into auth.users(id) values(owner_user),(other_user);
 insert into public.businesses(id,owner_id,name,slug,is_published) values(b,owner_user,'Pricing fixture','qa-'||b,true);
 foreach scenario in array array['fixed','equal_range','quote','range','from','up_to','appointment'] loop
  section:=gen_random_uuid();item:=gen_random_uuid();booking:=gen_random_uuid();
  insert into public.business_categories(id,business_id,name,section_item_type)
  values(section,b,scenario,case when scenario='appointment' then 'appointment' else 'consultation' end);
  insert into public.business_items(id,business_id,category_id,name,item_type,price,price_range_min,price_range_max,booking_fee)
  values(item,b,section,scenario,'service',case when scenario in ('fixed','equal_range','appointment') then 3000 else 0 end,
   case when scenario='equal_range' then 3000 when scenario in ('range','from') then 1500 end,
   case when scenario in ('equal_range','range','up_to') then 3000 end,100);
  insert into public.service_booking_requests(id,business_id,item_id,customer_name,contact_email,event_date,event_location,appointment_time)
  values(booking,b,item,'Test customer','fixture@example.invalid',current_date+14,'Fixture location',
   case when scenario='appointment' then time '10:00' end) returning updated_at into v;
  original_version:=v;
  set local role authenticated;perform set_config('request.jwt.claim.sub',other_user::text,true);
  begin perform public.save_consultation_pricing(booking,v,3000,500);raise exception 'wrong owner allowed';
  exception when raise_exception then if sqlerrm<>'Consultation unavailable.' then raise;end if;end;
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  if scenario='appointment' then
   begin perform public.save_consultation_pricing(booking,v,3000,500);raise exception 'appointment allowed';
   exception when raise_exception then if sqlerrm<>'Consultation unavailable.' then raise;end if;end;
   reset role;continue;
  end if;
  expected:=case when scenario in ('fixed','equal_range') then 3000 else 2345.67 end;
  if scenario in ('fixed','equal_range') then
   begin perform public.save_consultation_pricing(booking,v,2900,500);raise exception 'fixed override allowed';
   exception when raise_exception then if sqlerrm not like 'Use the fixed storefront price.%' then raise;end if;end;
  end if;
  begin perform public.save_consultation_pricing(booking,v,expected,expected+0.01);raise exception 'excess deposit allowed';
  exception when raise_exception then if sqlerrm not like 'Enter valid ZAR%' then raise;end if;end;
  perform public.save_consultation_pricing(booking,v,expected,500);
  select * into strict saved from public.service_booking_requests where id=booking;
  if (saved.consultation_total_zar,saved.consultation_deposit_zar) is distinct from (expected,500::numeric)
    or saved.status<>'pending' or saved.payment_method is not null or saved.payment_received_at is not null then
   raise exception 'saved pricing or status mismatch';
  end if;
  begin perform public.save_consultation_pricing(booking,original_version,expected,0);raise exception 'stale edit allowed';
  exception when raise_exception then if sqlerrm not like 'The booking has changed.%' then raise;end if;end;
  perform public.save_consultation_pricing(booking,saved.updated_at,expected,expected);
  select * into strict saved from public.service_booking_requests where id=booking;
  if saved.consultation_total_zar-saved.consultation_deposit_zar<>0 then raise exception 'full deposit balance';end if;
  reset role;
 end loop;
end $spec$;
rollback;
