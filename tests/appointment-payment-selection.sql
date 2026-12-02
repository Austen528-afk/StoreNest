begin;
do $spec$
declare cust uuid:=gen_random_uuid(); own uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); i uuid:=gen_random_uuid(); r uuid; tok uuid; ver timestamptz; prev timestamptz; snapshot jsonb; scenario text;
begin
 insert into auth.users(id) values(cust),(own),(outsider);
 insert into public.businesses(id,owner_id,name,slug) values(b,own,'QA Appointment','qa-'||b);
 insert into public.business_items(id,business_id,name,item_type,price) values(i,b,'QA service','service',50);
 foreach scenario in array array['signed','guest','consultation'] loop
  r:=gen_random_uuid(); tok:=gen_random_uuid();
  insert into public.service_booking_requests(id,business_id,item_id,customer_user_id,tracking_token,customer_name,contact_email,event_location,event_date,appointment_time)
  values(r,b,i,case when scenario<>'guest' then cust end,tok,'QA Customer','test@example.invalid','QA place',current_date+5,case when scenario<>'consultation' then time '10:30' end)
  returning updated_at into ver;
  select to_jsonb(x)-array['updated_at','payment_method','status'] into strict snapshot from public.service_booking_requests x where id=r;
  set local role authenticated;perform set_config('request.jwt.claim.sub',cust::text,true);
  begin perform public.confirm_pay_at_appointment(r,ver,tok);raise exception 'early confirmation';
  exception when raise_exception then if sqlerrm not like 'This appointment has changed.%' and sqlerrm<>'Appointment unavailable.' then raise;end if;end;
  if scenario='consultation' then reset role;continue;end if;
  perform set_config('request.jwt.claim.sub',own::text,true);
  perform public.respond_appointment(r,ver,'approve');prev:=ver;
  select updated_at into strict ver from public.service_booking_requests where id=r and status='awaiting_payment' and payment_method is null;
  perform set_config('request.jwt.claim.sub',outsider::text,true);
  begin perform public.confirm_pay_at_appointment(r,ver,case when scenario='guest' then gen_random_uuid() else tok end);raise exception 'unauthorized confirmation';
  exception when raise_exception then if sqlerrm<>'Appointment unavailable.' then raise;end if;end;
  if scenario='guest' then set local role anon;perform set_config('request.jwt.claim.sub','',true);
  else perform set_config('request.jwt.claim.sub',cust::text,true);end if;
  begin perform public.confirm_pay_at_appointment(r,prev,tok);raise exception 'stale confirmation';
  exception when raise_exception then if sqlerrm not like 'This appointment has changed.%' then raise;end if;end;
  perform public.confirm_pay_at_appointment(r,ver,tok);
  perform public.confirm_pay_at_appointment(r,ver,tok);
  if not exists(select from public.get_service_booking_progress_v2(r,tok) where booking_status='confirmed') then raise exception 'tracking missing confirmation';end if;
  set local role authenticated; perform set_config('request.jwt.claim.sub',own::text,true);
  if not exists(select from public.service_booking_requests x where id=r and status='confirmed' and payment_method='pay_at_appointment' and to_jsonb(x)-array['updated_at','payment_method','status']=snapshot) then raise exception 'incorrect business booking';end if;
  select updated_at into strict ver from public.service_booking_requests where id=r;
  perform set_config('request.jwt.claim.sub',outsider::text,true);
  begin perform public.undo_appointment_payment_method(r,ver,case when scenario='guest' then gen_random_uuid() else tok end);raise exception 'unauthorized undo';
  exception when raise_exception then if sqlerrm not like 'The payment method can no longer%' then raise;end if;end;
  if scenario='guest' then set local role anon;perform set_config('request.jwt.claim.sub','',true);
  else perform set_config('request.jwt.claim.sub',cust::text,true);end if;
  begin perform public.undo_appointment_payment_method(r,prev,tok);raise exception 'stale undo';
  exception when raise_exception then if sqlerrm not like 'The payment method can no longer%' then raise;end if;end;
  perform public.undo_appointment_payment_method(r,ver,tok);
  select updated_at into strict ver from public.get_service_booking_progress_v2(r,tok) where booking_status='awaiting_payment';
  perform public.confirm_pay_at_appointment(r,ver,tok);
  reset role;
  if not exists(select from public.service_booking_requests x where id=r and status='confirmed' and payment_method='pay_at_appointment' and to_jsonb(x)-array['updated_at','payment_method','status']=snapshot) then raise exception 'appointment changed';end if;
  update public.service_booking_requests set payment_received_at=clock_timestamp() where id=r returning updated_at into ver;
  set local role authenticated;perform set_config('request.jwt.claim.sub',cust::text,true);
  begin perform public.undo_appointment_payment_method(r,ver,tok);raise exception 'paid undo';
  exception when raise_exception then if sqlerrm not like 'The payment method can no longer%' then raise;end if;end;
  reset role;
  update public.service_booking_requests set status='completed',payment_method=null where id=r returning updated_at into ver;
  set local role authenticated;perform set_config('request.jwt.claim.sub',cust::text,true);
  begin perform public.undo_appointment_payment_method(r,ver,tok);raise exception 'completed undo';
  exception when raise_exception then if sqlerrm not like 'The payment method can no longer%' then raise;end if;end;
  reset role;
 end loop;
 if (select count(*) from public.service_booking_requests where business_id=b)<>3 or exists(select from public.storefront_orders where business_id=b) then raise exception 'duplicate or unexpected order';end if;
end $spec$;
rollback;
