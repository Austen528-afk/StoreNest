-- Coordinated release only. Replaces the unapplied feed-only proposal.
-- Stop manual writes before this transaction and resume on the new handler.
begin;
set local lock_timeout='5s';
lock table private.facebook_manual, private.facebook_publication_history in access exclusive mode;
do $migration$
begin
  if (select md5(prosrc) from pg_proc where oid=
    'public.facebook_manual_step(uuid,uuid,text,uuid,text,uuid,text,timestamptz)'::regprocedure)
    is distinct from '3e72da062da94880c8e42193124b998c'
    or (select md5(prosrc) from pg_proc where oid='private.facebook_archive_post()'::regprocedure)
    is distinct from '703020d5bfd312be794110a124112b1e' then
    raise exception 'Unexpected publication function revision';
  end if;
  -- Only the verified King Kota photo may be classified as an existing Standard post.
  if exists (select 1 from private.facebook_manual where phase <> 'unpublished'
    and not (phase='published' and item_id='8921b7dc-fa38-4a76-a2a9-ce12e2531bb9'
      and post_id='1420850784453881_122098678317584527')) then
    raise exception 'Recheck active post identity and finish reconciliation first';
  end if;
end
$migration$;

alter table private.facebook_manual add column ad_format text not null default 'premium'
  check (ad_format in ('standard','premium'));
-- A new version invalidates outstanding confirmation dialogs. No change to post or phase.
update private.facebook_manual set version=gen_random_uuid(),
  ad_format=case when phase='published' then 'standard' else 'premium' end;
-- Leave pre-migration history unclassified rather than guessing old formats.
alter table private.facebook_publication_history add column ad_format text
  check (ad_format in ('standard','premium'));

create or replace function private.facebook_archive_post() returns trigger
language plpgsql set search_path='' as $$
begin
  if old.post_id is not null and new.post_id is null then
    insert into private.facebook_publication_history
      (post_id,business_id,owner_id,account_id,page_id,item_id,previous_phase,previous_version,previous_changed_at,ad_format)
    values (old.post_id,old.business_id,old.owner_id,old.account_id,old.page_id,old.item_id,
            old.phase,old.version,old.changed_at,old.ad_format);
  elsif new.post_id is not null and exists (
    select 1 from private.facebook_publication_history where post_id=new.post_id
  ) then
    raise exception 'Previously removed Facebook post';
  end if;
  return new;
end $$;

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
  select m.* into r from private.facebook_manual m
    join public.businesses b on b.id=m.business_id and b.owner_id=m.owner_id
    join private.facebook_user_authorizations a on a.business_id=b.id and a.user_id=b.owner_id
      and a.facebook_user_id=m.account_id and a.selected_page_id=m.page_id
    join public.business_items i on i.business_id=m.business_id and i.id=m.item_id and i.item_type='product'
    where m.business_id=p_business and m.owner_id=p_owner and m.page_id=p_page
      and m.item_id=p_item and (p_action='status' or a.authorized_at=p_authorized)
    for update of m;
  if not found then return null; end if;
  select authorized_at into stamp from private.facebook_user_authorizations
    where business_id=p_business and user_id=p_owner and facebook_user_id=r.account_id and selected_page_id=p_page;
  if stamp is null then return null; end if;
  -- The stored selection is authoritative. A stale or unversioned publisher
  -- cannot reserve either format, even if its product and grant are valid.
  if p_action = 'publish_' || r.ad_format || '_v2' then
    select jsonb_build_object('slug',b.slug,'name',i.name,'price',i.price,'description',i.description,
      'image',i.image_url,'media',i.media_urls) into product
    from public.business_items i join public.businesses b on b.id=i.business_id
    where i.id=p_item and b.id=p_business and b.owner_id=p_owner and i.item_type='product'
      and i.name='King Kota' and i.price=25 and i.is_available and b.is_published;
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
