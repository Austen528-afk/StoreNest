begin;
do $spec$
declare cust uuid:=gen_random_uuid(); own uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid();
 b uuid:=gen_random_uuid(); i uuid:=gen_random_uuid(); r uuid; tok uuid; ver timestamptz; code text; attempt int; answer text; guest boolean;
begin
 insert into auth.users(id) values(cust),(own),(stranger);
 insert into public.businesses(id,owner_id,name,slug) values(b,own,'Test appointment','qa-'||b);
 insert into public.business_items(id,business_id,name,item_type,price) values(i,b,'Test service','service',10);
 foreach guest in array array[false,true] loop
  update public.business_items set price=case when guest then 75.25 else 120.50 end where id=i;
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
  select updated_at into strict ver from public.service_booking_requests where id=r;
  perform set_config('request.jwt.claim.sub',stranger::text,true);
  begin perform public.confirm_appointment_payment(r,120.50,ver);raise exception 'foreign receipt';
  exception when raise_exception then if sqlerrm not like 'Payment could not be recorded.%' then raise;end if;end;
  perform set_config('request.jwt.claim.sub',own::text,true);
  begin
   perform public.confirm_appointment_payment(r,1.00,ver);
   raise exception 'Accepted a different amount to the catalogue price';
  exception when raise_exception then
   if sqlerrm not like 'The service price has changed.%' then raise;end if;
  end;
  if not guest then
   perform public.confirm_appointment_payment(r,120.50,ver);
   if not exists(select from public.service_booking_requests where id=r and status='confirmed' and payment_received_zar=120.50 and payment_received_at is not null) then raise exception 'receipt changed completion';end if;
  end if;
  if public.verify_appointment_pin(r,code)<>'completed' then raise exception 'correct PIN failed';end if;
  if guest then
   select updated_at into strict ver from public.service_booking_requests where id=r and status='completed' and payment_received_at is null;
   perform public.confirm_appointment_payment(r,75.25,ver);
  end if;
  select updated_at into strict ver from public.service_booking_requests where id=r and status='completed';
  begin perform public.confirm_appointment_payment(r,99,ver);raise exception 'duplicate receipt';
  exception when raise_exception then if sqlerrm not like 'Payment could not be recorded.%' then raise;end if;end;
  if not exists(select from public.get_service_booking_progress_v3(r,tok) where booking_status='completed' and payment_received_at is not null and payment_received_zar=(case when guest then 75.25 else 120.50 end)) then raise exception 'customer receipt missing';end if;
  reset role;
 end loop;
 set local role authenticated;perform set_config('request.jwt.claim.sub',own::text,true);
 if (select sum(payment_received_zar) from public.service_booking_requests where business_id=b) is distinct from 195.75 then raise exception 'report total';end if;
 perform set_config('request.jwt.claim.sub',stranger::text,true);
 if exists(select from public.service_booking_requests where business_id=b) then raise exception 'foreign receipts visible';end if;
 reset role;
 if has_table_privilege('authenticated','storenest_booking_private.appointment_pins','select') or has_table_privilege('anon','storenest_booking_private.appointment_pins','select') then raise exception 'PIN table readable';end if;
end $spec$;
rollback;
