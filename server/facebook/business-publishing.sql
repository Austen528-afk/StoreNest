-- Apply once after owner-accounts and dinos-products, with posting paused.
begin;
set local lock_timeout='5s';
lock table private.facebook_manual, private.facebook_publication_history in access exclusive mode;
do $$
begin
  if (select md5(prosrc) from pg_proc where oid=
    'public.facebook_manual_step(uuid,uuid,text,uuid,text,uuid,text,timestamptz)'::regprocedure)
      is distinct from '09f9bf14ae1f511f30dfbf27d36709f5'
    or exists(select 1 from private.facebook_manual where phase not in ('published','unpublished'))
  then raise exception 'Check migration version and pending publications'; end if;
end $$;

-- Resolve the live business grant, never infer access from Page membership.
create view private.facebook_catalogue as
select b.id as business_id,b.owner_id,a.facebook_user_id as account_id,
  a.selected_page_id as page_id,i.id as item_id,a.authorized_at,
  coalesce(m.version,i.id) as version,coalesce(m.phase,'unpublished') as phase,
  coalesce(m.ad_format,'premium') as ad_format,m.post_id,
  coalesce(b.is_published and b.slug ~ '^[a-z0-9][a-z0-9-]{0,127}$'
    and i.approval_status in ('approved','legacy') and i.is_available and btrim(i.name)<>''
    and i.price>=0 and i.price<'Infinity'::numeric
    and photo.url like 'https://cypbjzbagezdelmemuhb.supabase.co/storage/v1/object/public/storenest-product-media/'||b.owner_id||'/'||b.id||'/%'
    and split_part(photo.url,'/',11) ~* '^[a-z0-9_-]{1,200}[.](jpe?g|png)$'
    and array_length(string_to_array(photo.url,'/'),1)=11,false) as eligible
from public.businesses b
join private.facebook_user_authorizations a on a.business_id=b.id and a.user_id=b.owner_id
  and a.selected_page_id ~ '^[0-9]{1,40}$' and a.facebook_user_id is not null
join public.business_items i on i.business_id=b.id and i.item_type in ('product','service')
left join private.facebook_manual m on m.business_id=b.id and m.page_id=a.selected_page_id and m.item_id=i.id
cross join lateral (select coalesce((
  select coalesce(e->>'url',e#>>'{}') from jsonb_array_elements(
    case when jsonb_typeof(to_jsonb(i.media_urls))='array' then to_jsonb(i.media_urls) else '[]'::jsonb end
  ) with ordinality media(e,n)
  where jsonb_typeof(e) in ('object','string') and coalesce(e->>'url',e#>>'{}') !~* '[.](mp4|mov|webm)([?#]|$)'
  order by n limit 1),i.image_url) as url) photo
where a.authorized_at is not null and (m.version is null or (m.owner_id=b.owner_id and m.account_id=a.facebook_user_id));
revoke all on private.facebook_catalogue from public,anon,authenticated,service_role;

create function public.facebook_catalogue_status(p_business uuid,p_owner uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Server only'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('page',page_id,'item',item_id,'version',version,
    'phase',phase,'post',post_id,'format',ad_format,'eligible',eligible)),'[]'::jsonb)
    from private.facebook_catalogue where business_id=p_business and owner_id=p_owner
    and (eligible or phase<>'unpublished'));
end $$;
revoke all on function public.facebook_catalogue_status(uuid,uuid) from public,anon,authenticated;
grant execute on function public.facebook_catalogue_status(uuid,uuid) to service_role;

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
      'post',post_id,'format',ad_format) from private.facebook_catalogue
      where business_id=p_business and owner_id=p_owner and page_id=p_page and item_id=p_item
      and (eligible or phase<>'unpublished'));
  end if;
  if p_action in ('select_standard_v2','select_premium_v2','publish_premium_v2') and p_version=p_item then
    insert into private.facebook_manual(business_id,owner_id,account_id,page_id,item_id,version,ad_format)
      select business_id,owner_id,account_id,page_id,item_id,item_id,'premium'
      from private.facebook_catalogue where business_id=p_business and owner_id=p_owner
      and page_id=p_page and item_id=p_item and authorized_at=p_authorized and eligible and version=p_item
      on conflict (business_id,page_id,item_id) do nothing;
  end if;
  select m.* into r from private.facebook_manual m
    join public.businesses b on b.id=m.business_id and b.owner_id=m.owner_id
    join private.facebook_user_authorizations a on a.business_id=b.id and a.user_id=b.owner_id
      and a.facebook_user_id=m.account_id and a.selected_page_id=m.page_id
    join public.business_items i on i.business_id=m.business_id and i.id=m.item_id and i.item_type in ('product','service')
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
    and not exists(select 1 from private.facebook_catalogue where item_id=p_item
      and business_id=p_business and owner_id=p_owner and page_id=p_page and eligible)
    then return null; end if;
  if p_action = 'publish_' || r.ad_format || '_v2' then
    select jsonb_build_object('slug',b.slug,'name',i.name,'price',i.price,'description',i.description,
      'item_type',i.item_type,'price_range_min',i.price_range_min,'price_range_max',i.price_range_max,
      'image',i.image_url,'media',i.media_urls) into product
    from public.business_items i join public.businesses b on b.id=i.business_id
    where i.id=p_item and b.id=p_business and b.owner_id=p_owner and i.item_type in ('product','service')
      and i.is_available and b.is_published;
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
create or replace function public.facebook_manual_confirm_absent(
  p_business uuid,p_owner uuid,p_page text,p_item uuid,p_version uuid,p_post text,p_authorized timestamptz
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  new_version uuid;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Server only'; end if;
  -- Never clear a replacement post or reconcile across a change of owner or grant.
  perform 1 from private.facebook_manual m
    join public.businesses b on b.id=m.business_id and b.owner_id=m.owner_id
    join public.business_items i on i.business_id=b.id and i.id=m.item_id and i.item_type in ('product','service')
    join private.facebook_user_authorizations a on a.business_id=b.id and a.user_id=b.owner_id
      and a.facebook_user_id=m.account_id and a.selected_page_id=m.page_id
    join vault.secrets s on s.id=a.token_secret_id
    where m.business_id=p_business and m.owner_id=p_owner and m.page_id=p_page and m.item_id=p_item
      and m.version=p_version and m.post_id=p_post and a.authorized_at=p_authorized
      and (m.phase in ('published','deleted') or
        (m.phase='removing' and m.changed_at<=now()-interval '60 seconds'))
      and a.authorized_at<=m.changed_at and a.page_selected_at<=m.changed_at
      and s.updated_at<=m.changed_at and length(s.secret)>0
    for update of m for share of b,i,a;
  if not found then return null; end if;

  update private.facebook_manual set phase='unpublished',post_id=null,version=gen_random_uuid(),changed_at=now()
    where business_id=p_business and owner_id=p_owner and page_id=p_page and item_id=p_item
      and version=p_version and post_id=p_post returning version into new_version;
  if not found then return null; end if;
  return jsonb_build_object('phase','unpublished','version',new_version,'post',null);
end $$;
revoke all on function public.facebook_manual_confirm_absent(uuid,uuid,text,uuid,uuid,text,timestamptz)
  from public,anon,authenticated;
grant execute on function public.facebook_manual_confirm_absent(uuid,uuid,text,uuid,uuid,text,timestamptz)
  to service_role;
create or replace function public.facebook_manual_confirm_present(
  p_business uuid,p_owner uuid,p_page text,p_item uuid,p_version uuid,p_post text,p_authorized timestamptz
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  new_version uuid;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Server only'; end if;
  -- Lock the ledger and its live ownership/authorization dependencies together.
  -- A fresh request stamp alone cannot distinguish a reconnect to the same Page.
  -- OAuth token rotation locks the authorization row before touching Vault.
  perform 1
    from private.facebook_manual m
    join public.businesses b on b.id=m.business_id and b.owner_id=m.owner_id
    join public.business_items i on i.business_id=b.id and i.id=m.item_id and i.item_type in ('product','service')
    join private.facebook_user_authorizations a on a.business_id=b.id and a.user_id=b.owner_id
      and a.facebook_user_id=m.account_id and a.selected_page_id=m.page_id
    join vault.secrets s on s.id=a.token_secret_id
    where m.business_id=p_business and m.owner_id=p_owner and m.page_id=p_page and m.item_id=p_item
      and m.phase='deleted' and m.version=p_version and m.post_id=p_post
      and a.authorized_at=p_authorized and a.authorized_at<=m.changed_at
      and a.page_selected_at<=m.changed_at and s.updated_at<=m.changed_at
      and length(s.secret)>0
    for update of m for share of b,i,a;
  if not found then return null; end if;

  -- Only a separate, positively verified read can restore the existing post.
  -- Do not mistake the immediate read after DELETE for evidence of a failed removal.
  update private.facebook_manual set phase='published',version=gen_random_uuid(),changed_at=now()
    where business_id=p_business and owner_id=p_owner and page_id=p_page and item_id=p_item
      and phase='deleted' and post_id=p_post and version=p_version
      and changed_at <= now()-interval '60 seconds'
    returning version into new_version;
  if not found then return null; end if;
  return jsonb_build_object('phase','published','version',new_version,'post',p_post);
end $$;
revoke all on function public.facebook_manual_confirm_present(uuid,uuid,text,uuid,uuid,text,timestamptz)
  from public,anon,authenticated;
grant execute on function public.facebook_manual_confirm_present(uuid,uuid,text,uuid,uuid,text,timestamptz)
  to service_role;

-- Keep pilot data intact but retire the old listing endpoint.
revoke execute on function public.facebook_dinos_status(uuid,uuid,text) from service_role;
commit;
