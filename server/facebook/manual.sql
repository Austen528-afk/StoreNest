-- Step 6.4. Run once after approval. No product, Vault or authorization writes.
begin;
create table private.facebook_manual (
  business_id uuid not null,
  owner_id uuid not null,
  account_id text not null,
  page_id text not null,
  item_id uuid not null,
  version uuid not null default gen_random_uuid(),
  phase text not null default 'unpublished' check (phase in
    ('unpublished','publishing','checking','published','removing','deleted')),
  post_id text unique,
  changed_at timestamptz not null default now(),
  primary key (business_id,page_id,item_id),
  check (post_id is null or (post_id ~ '^[0-9]+_[0-9]+$' and split_part(post_id,'_',1)=page_id)),
  check ((post_id is null) = (phase in ('unpublished','publishing')))
);
alter table private.facebook_manual enable row level security;
revoke all on private.facebook_manual from public, anon, authenticated, service_role;

-- Freeze the approved connection. A different owner, Facebook login, Page or
-- product cannot inherit this pilot by changing the business settings.
do $$
begin
  insert into private.facebook_manual(business_id,owner_id,account_id,page_id,item_id)
    select b.id,b.owner_id,a.facebook_user_id,a.selected_page_id,i.id
    from public.businesses b join private.facebook_user_authorizations a
      on a.business_id=b.id and a.user_id=b.owner_id
    join public.business_items i on i.business_id=b.id and i.item_type='product'
    where b.id='ffb63b63-ecd0-4c34-8136-50af201c1f68'
      and a.selected_page_id='1420850784453881'
      and a.authorized_at='2026-12-13 19:52:11.813162+00'::timestamptz
      and i.id='8921b7dc-fa38-4a76-a2a9-ce12e2531bb9' and i.name='King Kota' and i.price=25;
  if not found then raise exception 'Recheck the approved connection and product'; end if;
end $$;

-- Each transition is one short transaction. Never hold a lock over HTTP.
create function public.facebook_manual_step(p_business uuid,p_owner uuid,p_page text,p_item uuid,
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
  if p_action='publish' then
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
      when p_action='publish' and r.phase='unpublished' then 'publishing'
      when p_action='record' and r.phase='publishing' and p_post is not null then 'checking'
      when p_action='verified' and r.phase='checking' then 'published'
      when p_action='remove' and r.phase='published' then 'removing'
      when p_action='ack' and r.phase='removing' then 'deleted'
      when p_action='absent' and r.phase='deleted' then 'unpublished'
      when p_action='cancel' and r.phase='publishing' then 'unpublished'
      when p_action='cancel' and r.phase='removing' then 'published'
    end;
    if next_phase is null then return null; end if;
    update private.facebook_manual set phase=next_phase,version=gen_random_uuid(),changed_at=now(),
      post_id=case when next_phase='unpublished' then null when p_action='record' then p_post else post_id end
      where version=p_version and business_id=p_business and page_id=p_page and item_id=p_item returning * into r;
    if not found then return null; end if;
  end if;
  return jsonb_build_object('stamp',stamp,'phase',r.phase,'version',r.version,'post',r.post_id,'product',product);
end $$;
revoke all on function public.facebook_manual_step(uuid,uuid,text,uuid,text,uuid,text,timestamptz)
  from public,anon,authenticated;
grant execute on function public.facebook_manual_step(uuid,uuid,text,uuid,text,uuid,text,timestamptz)
  to service_role;
commit;
