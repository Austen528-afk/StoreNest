alter table public.businesses
 drop constraint businesses_shop_status_mode_check,
 add constraint businesses_shop_status_mode_check
 check (shop_status_mode in ('closed','open','available_for_bookings','hours'));
