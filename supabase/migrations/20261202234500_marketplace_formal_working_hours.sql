-- Add the saved hours summary to the existing public listing result.
-- PostgreSQL requires recreating the function to extend its return columns.
drop function public.browse_storenest_category(text, boolean);
create function public.browse_storenest_category(category_slug text, include_shop_status boolean)
returns table(id uuid,name text,slug text,category text,description text,location text,logo_url text,
 section_id uuid,shop_status_mode text,shop_schedule jsonb,hours_summary text)
language sql stable security invoker set search_path='' as $$
 select listing.*, b.shop_status_mode,b.shop_schedule,b.operating_hours->>'summary'
 from public.browse_storenest_category(category_slug) listing
 join public.businesses b on b.id=listing.id
 where include_shop_status order by lower(listing.name),listing.id
$$;
revoke all on function public.browse_storenest_category(text,boolean) from public;
grant execute on function public.browse_storenest_category(text,boolean) to anon,authenticated;
