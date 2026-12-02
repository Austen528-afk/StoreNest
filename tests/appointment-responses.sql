-- Run against a StoreNest test database with the appointment migrations applied.
begin;
do $spec$
declare own uuid:=gen_random_uuid(); shopper uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid();
 b uuid:=gen_random_uuid(); i uuid:=gen_random_uuid(); guest_token uuid:=gen_random_uuid(); guest_digest uuid;
 r uuid; initial timestamptz; ver timestamptz; slot date:=current_date+14; outcome text; scenario text; result record;
begin
 insert into auth.users(id) values(own),(shopper),(outsider);
 insert into public.businesses(id,owner_id,name,slug,is_published) values(b,own,'QA appointment','qa-'||b,true);
 insert into public.business_items(id,business_id,name,item_type,price) values(i,b,'QA appointment','service',10);
 foreach scenario in array array['approve','decline','accept','counter','cancel','guest','consultation'] loop
  r:=gen_random_uuid(); guest_token:=gen_random_uuid();
  insert into public.service_booking_requests(id,business_id,item_id,customer_user_id,tracking_token,customer_name,contact_email,event_date,event_location,appointment_time)
  values(r,b,i,case when scenario='guest' then null else shopper end,guest_token,'Test Shopper','test@example.invalid',slot,'Test location',case when scenario='consultation' then null else time '10:30' end)
  returning updated_at,tracking_token into initial,guest_digest;
  set local role authenticated;perform set_config('request.jwt.claim.sub',own::text,true);
  if scenario='consultation' then
    begin perform public.respond_appointment(r,initial,'approve');raise exception 'consultation incorrectly handled'; exception when raise_exception then if sqlerrm<>'Appointment unavailable' then raise;end if;end;
    update public.service_booking_requests set status='accepted' where id=r; if not found then raise exception 'legacy accept failed';end if;
    update public.service_booking_requests set status='completed' where id=r; if not found then raise exception 'legacy complete failed';end if;
  else
    update public.service_booking_requests set status='accepted' where id=r;if found then raise exception 'unilateral legacy update';end if;
    if scenario in ('approve','decline') then
      perform public.respond_appointment(r,initial,scenario);
      outcome:=case when scenario='approve' then 'awaiting_payment' else 'declined' end;
    else
      perform public.respond_appointment(r,initial,'offer',null,slot+1,'14:45','Afternoon available');
      select updated_at into strict ver from public.service_booking_requests where id=r and status='alternative_proposed';
      if scenario='guest' then
       set local role anon;perform set_config('request.jwt.claim.sub','',true);
       select * into strict result from public.get_service_booking_progress_v2(r,guest_token);
       if result.appointment_note is distinct from 'Afternoon available' or result.appointment_time is distinct from time '14:45' then raise exception 'guest details';end if;
       if guest_token=guest_digest then raise exception 'guest token exposed';end if;
       begin perform public.respond_appointment(r,ver,'accept',guest_digest);raise exception 'digest replay';exception when raise_exception then if sqlerrm<>'Appointment unavailable' then raise;end if;end;
       perform public.respond_appointment(r,ver,'accept',guest_token);outcome:='awaiting_payment';
      else
       perform set_config('request.jwt.claim.sub',outsider::text,true);
       begin perform public.respond_appointment(r,ver,'accept',guest_token);raise exception 'foreign user accepted';exception when raise_exception then if sqlerrm<>'Appointment unavailable' then raise;end if;end;
       perform set_config('request.jwt.claim.sub',shopper::text,true);
       begin perform public.respond_appointment(r,initial,'accept');raise exception 'stale acceptance';exception when raise_exception then if sqlerrm not like 'This appointment has changed.%' then raise;end if;end;
       perform public.respond_appointment(r,ver,scenario,null,slot+2,time '16:00');
       outcome:=case scenario when 'counter' then 'pending' when 'cancel' then 'cancelled' else 'awaiting_payment' end;
      end if;
    end if;
    set local role authenticated;perform set_config('request.jwt.claim.sub',own::text,true);
    select * into strict result from public.service_booking_requests where id=r;
    if result.status is distinct from outcome then raise exception 'unexpected status for %',scenario;end if;
    if scenario='counter' then
      if result.event_date<>slot+2 or result.appointment_time<>time '16:00' then raise exception 'counter slot lost';end if;
      perform public.respond_appointment(r,result.updated_at,'approve');
      if not exists(select from public.service_booking_requests where id=r and status='awaiting_payment' and appointment_time=time '16:00') then raise exception 'counter approval';end if;
    end if;
  end if;
  reset role;
 end loop;
end $spec$;
rollback;
