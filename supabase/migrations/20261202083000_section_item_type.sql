alter table public.business_categories
  add column section_item_type text not null default 'product'
  check (section_item_type in ('product', 'appointment', 'consultation'));

-- Preserve the owner form's existing service default for these storefronts.
update public.business_categories as section
set section_item_type = 'appointment'
from public.businesses as business
where business.id = section.business_id
  and business.category in (
    'events-decor', 'Catering and Decor Services', 'Home & Decor', 'Events & Entertainment',
    'local-services', 'Other Services', 'Professional Services'
  );
