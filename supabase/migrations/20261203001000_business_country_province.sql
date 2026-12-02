-- Keep the existing location as the exact location. Province is intentionally unset
-- for existing businesses until the owner selects the correct province.
alter table public.businesses
 add column country text not null default 'South Africa',
 add column province text;
