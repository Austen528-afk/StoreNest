-- Both service classes use one booking reference through PIN completion.
begin;
do $test$
declare owner_id uuid:=gen_random_uuid(); customer_id uuid:=gen_random_uuid();
 business uuid:=gen_random_uuid(); section uuid; item uuid; booking uuid; token uuid;
 kind text; scenario text; v timestamptz; pin text; preferred date:=current_date+14;
 t time; customer uuid; result record;
begin
 insert into auth.users(id) values(owner_id),(customer_id);
 insert into public.businesses(id,owner_id,name,slug,is_published) values(business,owner_id,'Fixture','fixture-'||business,true);
 foreach kind in array array['appointment','consultation'] loop
  section:=gen_random_uuid(); item:=gen_random_uuid();
  insert into public.business_categories(id,business_id,name,section_item_type) values(section,business,kind,kind);
  insert into public.business_items(id,business_id,name,item_type,category_id,price) values(item,business,kind,'service',section,100);
  -- Seed a published listing for this transaction-only fixture before entering the customer role.
  update public.business_items set approval_status='approved',reviewed_at=clock_timestamp(),reviewed_by=owner_id,legitimacy_passed=true,safety_passed=true,is_available=true where id=item;
  t:=case when kind='appointment' then time '10:30' end;
  foreach scenario in array array['approve','decline','counter','guest'] loop
   booking:=gen_random_uuid(); token:=gen_random_uuid(); customer:=case when scenario<>'guest' then customer_id end;
   if customer is null then set local role anon;else set local role authenticated;end if;
   perform set_config('request.jwt.claim.sub',coalesce(customer::text,''),true);
   insert into public.service_booking_requests(id,business_id,item_id,customer_user_id,tracking_token,customer_name,contact_email,event_date,event_location,appointment_time)
   values(booking,business,item,customer,token,'Fixture customer','fixture@example.invalid',preferred,'Fixture location',t);
   set local role authenticated;perform set_config('request.jwt.claim.sub',owner_id::text,true);
   select * into strict result from public.service_booking_requests where id=booking and status='pending';
   if result.is_consultation<>(kind='consultation') or result.appointment_time is distinct from t then raise exception 'incorrect booking type';end if;
   v:=result.updated_at;
   if scenario='decline' then
    perform public.respond_appointment(booking,v,'decline');
    if not exists(select from public.service_booking_requests where id=booking and status='declined') then raise exception 'decline';end if;
    reset role;continue;
   elsif scenario in ('counter','guest') then
    perform public.respond_appointment(booking,v,'offer',null,preferred+1,t,'Alternative date');
    select updated_at into strict v from public.service_booking_requests where id=booking and status='alternative_proposed';
    if customer is null then set local role anon;end if;
    perform set_config('request.jwt.claim.sub',coalesce(customer::text,''),true);
    perform public.respond_appointment(booking,v,case when scenario='counter' then 'counter' else 'accept' end,token,preferred+2,t);
    set local role authenticated;perform set_config('request.jwt.claim.sub',owner_id::text,true);
    if scenario='counter' then select updated_at into strict v from public.service_booking_requests where id=booking and status='pending';end if;
   end if;
   if scenario<>'guest' then perform public.respond_appointment(booking,v,'approve');end if;
   select updated_at into strict v from public.service_booking_requests where id=booking and status='awaiting_payment';
   if customer is null then set local role anon;end if;
   perform set_config('request.jwt.claim.sub',coalesce(customer::text,''),true);
   perform public.confirm_pay_at_appointment(booking,v,token);
   select * into strict result from public.get_service_booking_progress_v3(booking,token);
   if result.booking_status<>'confirmed' or result.appointment_time is distinct from t then raise exception 'tracking';end if;
   pin:=public.read_appointment_pin(booking,token);
   if pin is null or pin !~ '^[0-9]{6}$' then raise exception 'missing PIN';end if;
   set local role authenticated;perform set_config('request.jwt.claim.sub',owner_id::text,true);
   if public.verify_appointment_pin(booking,'000000')<>'incorrect' then raise exception 'incorrect PIN handling';end if;
   if public.verify_appointment_pin(booking,pin)<>'completed' then raise exception 'completion';end if;
   if not exists(select from public.service_booking_requests where id=booking and status='completed' and payment_method='pay_at_appointment' and payment_received_at is null) then raise exception 'unexpected payment state';end if;
   reset role;
  end loop;
 end loop;
end $test$;
rollback;
