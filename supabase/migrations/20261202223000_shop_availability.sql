alter table public.businesses
 add column shop_status_mode text not null default 'open' check (shop_status_mode in ('closed','open','hours')),
 add column shop_schedule jsonb,
 add constraint shop_hours_have_schedule check (shop_status_mode <> 'hours' or shop_schedule is not null);

-- Retain the original listing query and its one-argument API for installed clients.
create function public.browse_storenest_category(category_slug text, include_shop_status boolean)
returns table(id uuid,name text,slug text,category text,description text,location text,logo_url text,
 section_id uuid,shop_status_mode text,shop_schedule jsonb)
language sql stable security invoker set search_path='' as $$
 select listing.*, b.shop_status_mode,b.shop_schedule
 from public.browse_storenest_category(category_slug) listing
 join public.businesses b on b.id=listing.id
 where include_shop_status order by lower(listing.name),listing.id
$$;
revoke all on function public.browse_storenest_category(text,boolean) from public;
grant execute on function public.browse_storenest_category(text,boolean) to anon,authenticated;
