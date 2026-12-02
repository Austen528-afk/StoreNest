begin;
do $spec$
declare cust uuid:=gen_random_uuid(); own uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid();
 b uuid:=gen_random_uuid(); i uuid:=gen_random_uuid(); r uuid; tok uuid; ver timestamptz; code text; attempt int; answer text; guest boolean;
begin
 insert into auth.users(id) values(cust),(own),(stranger);
 insert into public.businesses(id,owner_id,name,slug) values(b,own,'Test appointment','qa-'||b);
 insert into public.business_items(id,business_id,name,item_type,price) values(i,b,'Test service','service',10);
 foreach guest in array array[false,true] loop
  r:=gen_random_uuid();tok:=gen_random_uuid();
  insert into public.service_booking_requests(id,business_id,item_id,customer_user_id,tracking_token,customer_name,contact_email,event_location,event_date,appointment_time)
  values(r,b,i,case when not guest then cust end,tok,'Test customer','qa@example.invalid','Test venue',current_date+2,'15:00') returning updated_at into ver;
  set local role authenticated; perform set_config('request.jwt.claim.sub',own::text,true);
  perform public.respond_appointment(r,ver,'approve');
  select updated_at into strict ver from public.service_booking_requests where id=r;
  perform set_config('request.jwt.claim.sub',cust::text,true);
  if guest then set local role anon;perform set_config('request.jwt.claim.sub','',true);end if;
  if public.read_appointment_pin(r,tok) is not null then raise exception 'early PIN';end if;
  perform public.confirm_pay_at_appointment(r,ver,tok);
  code:=public.read_appointment_pin(r,tok);
  if code is null or code !~ '^[0-9]{6}$' then raise exception 'missing customer PIN';end if;
  set local role authenticated;perform set_config('request.jwt.claim.sub',stranger::text,true);
  if public.read_appointment_pin(r,case when guest then gen_random_uuid() else tok end) is not null then raise exception 'foreign PIN visible';end if;
  begin perform public.verify_appointment_pin(r,code);raise exception 'foreign verifier';
  exception when raise_exception then if sqlerrm<>'Confirmed appointment unavailable.' then raise;end if;end;
  perform set_config('request.jwt.claim.sub',own::text,true);
  if public.read_appointment_pin(r,null) is not null then raise exception 'owner PIN visible';end if;
  update public.service_booking_requests set status='completed' where id=r;
  if found then raise exception 'unverified completion';end if;
  for attempt in 1..5 loop
   answer:=public.verify_appointment_pin(r,'000000');
   if answer<>(case when attempt=5 then 'locked' else 'incorrect' end) then raise exception 'incorrect retry restriction';end if;
  end loop;
  if public.verify_appointment_pin(r,code)<>'locked' then raise exception 'lockout bypassed';end if;
  if not exists(select from public.service_booking_requests where id=r and status='confirmed') then raise exception 'wrong PIN completed appointment';end if;
  reset role;
  update storenest_booking_private.appointment_pins set locked_until=clock_timestamp()-interval '1 second' where booking_id=r;
  set local role authenticated;perform set_config('request.jwt.claim.sub',own::text,true);
  if public.verify_appointment_pin(r,code)<>'completed' then raise exception 'correct PIN failed';end if;
  if not exists(select from public.service_booking_requests where id=r and status='completed' and payment_method='pay_at_appointment'
   and payment_received_at is null and item_id=i and business_id=b) then raise exception 'completion changed payment or identity';end if;
  begin perform public.verify_appointment_pin(r,code);raise exception 'PIN reused';
  exception when raise_exception then if sqlerrm<>'Confirmed appointment unavailable.' then raise;end if;end;
  perform set_config('request.jwt.claim.sub',cust::text,true);
  if public.read_appointment_pin(r,tok) is not null or not exists(select from public.get_service_booking_progress_v2(r,tok) where booking_status='completed') then raise exception 'incorrect customer tracking';end if;
  reset role;
 end loop;
 if has_table_privilege('authenticated','storenest_booking_private.appointment_pins','select') or has_table_privilege('anon','storenest_booking_private.appointment_pins','select') then raise exception 'PIN table readable';end if;
end $spec$;
rollback;
