-- Set the type before the existing listing review trigger evaluates the item.
create function private.assign_section_item_type() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare section_type text;
begin
  if new.category_id is not null then
    select c.section_item_type into section_type
    from public.business_categories c
    where c.id = new.category_id and c.business_id = new.business_id
    for share;
    if found then
      new.item_type := case when section_type = 'product' then 'product' else 'service' end;
    end if;
  end if;
  return new;
end;
$$;

create trigger assign_section_item_type
before insert or update of category_id, item_type on public.business_items
for each row execute function private.assign_section_item_type();

create function private.sync_section_item_types() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare target_type text := case when new.section_item_type = 'product' then 'product' else 'service' end;
begin
  update public.business_items
  set item_type = target_type
  where business_id = new.business_id and category_id = new.id and item_type <> target_type;
  return new;
end;
$$;

create trigger sync_section_item_types
after update of section_item_type on public.business_categories
for each row when (old.section_item_type is distinct from new.section_item_type)
execute function private.sync_section_item_types();
