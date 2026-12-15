-- Phase 1. Apply once after feed-reservation.sql, with manual publishing paused.
begin;
set local lock_timeout='5s';
lock table private.facebook_manual, private.facebook_publication_history in access exclusive mode;
do $$
begin
  if (select md5(prosrc) from pg_proc where oid=
    'public.facebook_manual_step(uuid,uuid,text,uuid,text,uuid,text,timestamptz)'::regprocedure)
      is distinct from '209d3639863f3fcfe2f3fc269245c7da'
    or exists(select 1 from private.facebook_manual where phase not in ('published','unpublished'))
  then raise exception 'Review ledger version and pending actions first'; end if;
end $$;

-- Preserve the approved identity independently of the pilot product's lifetime.
create table private.facebook_dinos_binding (
  business_id uuid primary key check (business_id='ffb63b63-ecd0-4c34-8136-50af201c1f68'),
  owner_id uuid not null, account_id text not null,
  page_id text not null check (page_id='1420850784453881')
);
alter table private.facebook_dinos_binding enable row level security;
revoke all on private.facebook_dinos_binding from public,anon,authenticated,service_role;
do $$
begin
  insert into private.facebook_dinos_binding
    select m.business_id,m.owner_id,m.account_id,m.page_id from private.facebook_manual m
    join public.businesses b on b.id=m.business_id and b.owner_id=m.owner_id and b.slug='dinos'
    join private.facebook_user_authorizations a on a.business_id=b.id and a.user_id=b.owner_id
      and a.facebook_user_id=m.account_id and a.selected_page_id=m.page_id
    where m.item_id='8921b7dc-fa38-4a76-a2a9-ce12e2531bb9';
  if not found then raise exception 'Approved DINOS connection changed'; end if;
end $$;

-- No insert on list, preview or read-only check. Before first selection or
-- publication the item UUID represents an untouched Premium selection.
create view private.facebook_dinos_catalogue as
select d.*,i.id as item_id,a.authorized_at,
  coalesce(m.version,i.id) as version,coalesce(m.phase,'unpublished') as phase,
  coalesce(m.ad_format,'premium') as ad_format,m.post_id,
  coalesce(b.is_published and b.slug='dinos' and i.is_available and btrim(i.name)<>''
    and i.price>=0 and i.price<'Infinity'::numeric
    and photo.url like 'https://cypbjzbagezdelmemuhb.supabase.co/storage/v1/object/public/storenest-product-media/'||d.owner_id||'/'||d.business_id||'/%'
    and split_part(photo.url,'/',11) ~* '^[a-z0-9_-]{1,200}[.](jpe?g|png)$'
    and array_length(string_to_array(photo.url,'/'),1)=11,false) as eligible
from private.facebook_dinos_binding d
join public.businesses b on b.id=d.business_id and b.owner_id=d.owner_id
join private.facebook_user_authorizations a on a.business_id=b.id and a.user_id=d.owner_id
  and a.facebook_user_id=d.account_id and a.selected_page_id=d.page_id
join public.business_items i on i.business_id=b.id and i.item_type='product'
left join private.facebook_manual m on m.business_id=b.id and m.page_id=d.page_id and m.item_id=i.id
cross join lateral (select coalesce((
  select coalesce(e->>'url',e#>>'{}') from jsonb_array_elements(
    case when jsonb_typeof(to_jsonb(i.media_urls))='array' then to_jsonb(i.media_urls) else '[]'::jsonb end
  ) with ordinality media(e,n)
  where jsonb_typeof(e) in ('object','string') and coalesce(e->>'url',e#>>'{}') !~* '[.](mp4|mov|webm)([?#]|$)'
  order by n limit 1),i.image_url) as url) photo
where a.authorized_at is not null and (m.version is null or (m.owner_id=d.owner_id and m.account_id=d.account_id));
revoke all on private.facebook_dinos_catalogue from public,anon,authenticated,service_role;

create function public.facebook_dinos_status(p_business uuid,p_owner uuid,p_page text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Server only'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('item',item_id,'version',version,
    'phase',phase,'post',post_id,'format',ad_format,'eligible',eligible)),'[]'::jsonb)
    from private.facebook_dinos_catalogue where business_id=p_business and owner_id=p_owner
    and page_id=p_page and (eligible or phase<>'unpublished'));
end $$;
revoke all on function public.facebook_dinos_status(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.facebook_dinos_status(uuid,uuid,text) to service_role;

create or replace function public.facebook_manual_step(p_business uuid,p_owner uuid,p_page text,p_item uuid,
  p_action text,p_version uuid,p_post text,p_authorized timestamptz)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  r private.facebook_manual%rowtype;
  product jsonb;
  next_phase text;
  stamp timestamptz;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Server only'; end if;
  if p_action='status' then
    return (select jsonb_build_object('stamp',authorized_at,'phase',phase,'version',version,
      'post',post_id,'format',ad_format) from private.facebook_dinos_catalogue
      where business_id=p_business and owner_id=p_owner and page_id=p_page and item_id=p_item
      and (eligible or phase<>'unpublished'));
  end if;
  if p_action in ('select_standard_v2','select_premium_v2','publish_premium_v2') and p_version=p_item then
    insert into private.facebook_manual(business_id,owner_id,account_id,page_id,item_id,version,ad_format)
      select business_id,owner_id,account_id,page_id,item_id,item_id,'premium'
      from private.facebook_dinos_catalogue where business_id=p_business and owner_id=p_owner
      and page_id=p_page and item_id=p_item and authorized_at=p_authorized and eligible and version=p_item
      on conflict (business_id,page_id,item_id) do nothing;
  end if;
  select m.* into r from private.facebook_manual m
    join private.facebook_dinos_binding d on d.business_id=m.business_id and d.owner_id=m.owner_id
      and d.account_id=m.account_id and d.page_id=m.page_id
    join public.businesses b on b.id=m.business_id and b.owner_id=m.owner_id
    join private.facebook_user_authorizations a on a.business_id=b.id and a.user_id=b.owner_id
      and a.facebook_user_id=m.account_id and a.selected_page_id=m.page_id
    join public.business_items i on i.business_id=m.business_id and i.id=m.item_id and i.item_type='product'
    where m.business_id=p_business and m.owner_id=p_owner and m.page_id=p_page
      and m.item_id=p_item and a.authorized_at=p_authorized
    for update of m for share of b,i,a;
  if not found then return null; end if;
  select authorized_at into stamp from private.facebook_user_authorizations
    where business_id=p_business and user_id=p_owner and facebook_user_id=r.account_id and selected_page_id=p_page;
  if stamp is null then return null; end if;
  -- The stored selection is authoritative. A stale or unversioned publisher
  -- cannot reserve either format, even if its product and grant are valid.
  if p_action in ('select_standard_v2','select_premium_v2','publish_standard_v2','publish_premium_v2')
    and not exists(select 1 from private.facebook_dinos_catalogue where item_id=p_item
      and business_id=p_business and owner_id=p_owner and page_id=p_page and eligible)
    then return null; end if;
  if p_action = 'publish_' || r.ad_format || '_v2' then
    select jsonb_build_object('slug',b.slug,'name',i.name,'price',i.price,'description',i.description,
      'image',i.image_url,'media',i.media_urls) into product
    from public.business_items i join public.businesses b on b.id=i.business_id
    where i.id=p_item and b.id=p_business and b.owner_id=p_owner and i.item_type='product'
      and b.slug='dinos' and i.is_available and b.is_published;
    if product is null then return null; end if;
  end if;
  if p_action is distinct from 'status' then
    if p_version is distinct from r.version then return null; end if;
    next_phase := case
      when p_action in ('select_standard_v2','select_premium_v2') and r.phase='unpublished' then 'unpublished'
      when p_action = 'publish_' || r.ad_format || '_v2' and r.phase='unpublished' then 'publishing'
      when p_action='record' and r.phase='publishing' and p_post is not null then 'checking'
      when p_action='verified' and r.phase='checking' then 'published'
      when p_action='remove_v2' and r.phase='published' then 'removing'
      when p_action='ack' and r.phase='removing' then 'deleted'
      when p_action='absent' and r.phase='deleted' then 'unpublished'
      when p_action='cancel' and r.phase='publishing' then 'unpublished'
      when p_action='cancel' and r.phase='removing' then 'published'
    end;
    if next_phase is null then return null; end if;
    update private.facebook_manual set phase=next_phase,version=gen_random_uuid(),changed_at=now(),
      ad_format=case p_action when 'select_standard_v2' then 'standard'
                             when 'select_premium_v2' then 'premium' else ad_format end,
      post_id=case when next_phase='unpublished' then null when p_action='record' then p_post else post_id end
      where version=p_version and business_id=p_business and page_id=p_page and item_id=p_item returning * into r;
    if not found then return null; end if;
  end if;
  return jsonb_build_object('stamp',stamp,'phase',r.phase,'version',r.version,'post',r.post_id,'product',product,'format',r.ad_format);
end $$;
commit;
