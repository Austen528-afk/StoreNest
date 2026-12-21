-- Run once, in a transaction. Existing unadjusted catalogue prices are the initial normal prices.
-- Never touch orders, receipts, booking fees or payment records.
begin;
set local lock_timeout='5s';
lock table public.business_items in access exclusive mode;
create temporary table sn_original_catalogue on commit drop as
select id,to_jsonb(b) as original from public.business_items b;
alter table public.business_items
  add column normal_price numeric(12,2),
  add column normal_price_range_min numeric(12,2),
  add column normal_price_range_max numeric(12,2),
  add column normal_fashion_color_sets jsonb,
  add column normal_customization_options jsonb;

create function public.storenest_store_price(amount numeric)
returns numeric language plpgsql immutable strict set search_path = '' as $$
begin
  if amount < 0 or amount >= 10000000000 or amount <> round(amount,2) then
    raise exception 'Invalid normal price';
  end if;
  return round(amount * 1.05, 2);
end $$;

create function public.storenest_adjust_choices(choices jsonb)
returns jsonb language sql immutable strict set search_path = '' as $$
  select coalesce(jsonb_agg(case when nullif(trim(choice->>'price'),'') is null then choice
    else choice || jsonb_build_object('price',public.storenest_store_price((choice->>'price')::numeric))
    end order by pos),'[]'::jsonb)
  from jsonb_array_elements(choices) with ordinality as t(choice,pos)
$$;

create function public.storenest_prepare_catalogue_prices()
returns trigger language plpgsql set search_path = '' as $$
declare
  variant jsonb;
  grp jsonb;
begin
  if new.normal_price is null then
    raise exception 'Reload the owner panel to supply the normal price';
  end if;
  if tg_op='UPDATE' and old.normal_price is not null and
    (new.price,new.price_range_min,new.price_range_max,new.fashion_color_sets,new.customization_options)
    is distinct from
    (old.price,old.price_range_min,old.price_range_max,old.fashion_color_sets,old.customization_options) then
    raise exception 'Edit normal prices through the updated owner panel';
  end if;
  new.price := public.storenest_store_price(new.normal_price);
  new.price_range_min := public.storenest_store_price(new.normal_price_range_min);
  new.price_range_max := public.storenest_store_price(new.normal_price_range_max);
  new.fashion_color_sets := '[]'::jsonb;
  for variant in select value from jsonb_array_elements(new.normal_fashion_color_sets) loop
    if nullif(trim(variant->>'price'),'') is not null then
      variant := variant || jsonb_build_object('price',public.storenest_store_price((variant->>'price')::numeric));
    end if;
    if nullif(trim(variant->>'sharedBasePrice'),'') is not null then
      variant := variant || jsonb_build_object('sharedBasePrice',public.storenest_store_price((variant->>'sharedBasePrice')::numeric));
    end if;
    if jsonb_typeof(variant->'sizes')='array' then
      variant := variant || jsonb_build_object('sizes',public.storenest_adjust_choices(variant->'sizes'));
    end if;
    new.fashion_color_sets := new.fashion_color_sets || jsonb_build_array(variant);
  end loop;
  new.customization_options := '[]'::jsonb;
  for grp in select value from jsonb_array_elements(new.normal_customization_options) loop
    if grp->>'priceMode'='fixed' and grp->>'selection'='single' then
      grp := grp || jsonb_build_object('options',public.storenest_adjust_choices(grp->'options'));
    end if;
    new.customization_options := new.customization_options || jsonb_build_array(grp);
  end loop;
  return new;
end $$;

create trigger storenest_catalogue_prices before insert or update of
  normal_price,normal_price_range_min,normal_price_range_max,normal_fashion_color_sets,normal_customization_options,
  price,price_range_min,price_range_max,fashion_color_sets,customization_options
on public.business_items for each row execute function public.storenest_prepare_catalogue_prices();

-- This one-time rewrite must not submit approved items for a fresh review.
-- The exclusive lock prevents concurrent edits. All owner writes retain their review rules.
do $guard$
begin
 if exists(select from pg_trigger where tgrelid='public.business_items'::regclass and tgname='guard_item_approval' and tgenabled='O') then
   alter table public.business_items disable trigger guard_item_approval;
   perform set_config('storenest.restore_item_guard','yes',true);
 end if;
end $guard$;
update public.business_items set normal_price=price,normal_price_range_min=price_range_min,
  normal_price_range_max=price_range_max,normal_fashion_color_sets=coalesce(fashion_color_sets,'[]'),
  normal_customization_options=coalesce(customization_options,'[]')
where normal_price is null;
do $verify$
begin
 if current_setting('storenest.restore_item_guard',true)='yes' then
   alter table public.business_items enable trigger guard_item_approval;
 end if;
 if exists (
   select from public.business_items b full join sn_original_catalogue o using(id)
   where o.id is null or b.id is null or
   (to_jsonb(b)-array['normal_price','normal_price_range_min','normal_price_range_max','normal_fashion_color_sets','normal_customization_options','price','price_range_min','price_range_max','fashion_color_sets','customization_options'])
    is distinct from (o.original-array['price','price_range_min','price_range_max','fashion_color_sets','customization_options'])
   or b.normal_price is distinct from (o.original->>'price')::numeric
   or b.price is distinct from round((o.original->>'price')::numeric*1.05,2)
   or b.price_range_min is distinct from round((o.original->>'price_range_min')::numeric*1.05,2)
   or b.price_range_max is distinct from round((o.original->>'price_range_max')::numeric*1.05,2)
   or b.normal_fashion_color_sets is distinct from coalesce(nullif(o.original->'fashion_color_sets','null'::jsonb),'[]'::jsonb)
   or b.normal_customization_options is distinct from coalesce(nullif(o.original->'customization_options','null'::jsonb),'[]'::jsonb)
 ) then raise exception 'Catalogue verification failed, rolling back'; end if;
end $verify$;
alter table public.business_items alter column normal_price set not null,
  alter column normal_fashion_color_sets set default '[]', alter column normal_fashion_color_sets set not null,
  alter column normal_customization_options set default '[]', alter column normal_customization_options set not null;

-- Preserve the installed checkout function and any unrelated local changes.
-- Patch only the two known fallback expressions. Abort on unexpected checkout versions.
do $patch$
declare
  definition text := pg_get_functiondef('public.prepare_storefront_order()'::regprocedure);
  base_expr text := 'v_unit_price := v_product.price;';
  size_expr text := 'v_fixed_price := v_extra;';
begin
  if array_length(string_to_array(definition,base_expr),1) <> 2 or
     array_length(string_to_array(definition,size_expr),1) <> 2 then
    raise exception 'Review installed checkout price logic before migrating';
  end if;
  definition := replace(definition,base_expr,$base$v_unit_price := coalesce(
      nullif(btrim(v_fashion_color->>'sharedBasePrice'),'')::numeric,v_product.price);$base$);
  definition := replace(definition,size_expr,$size$v_fixed_price := case
            when v_group_id='fashion-size' and nullif(btrim(v_option->>'price'),'') is null
            then v_unit_price else v_extra end;$size$);
  execute definition;
end $patch$;
commit;
