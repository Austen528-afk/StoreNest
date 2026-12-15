-- Synthetic fixture for an empty, disposable PostgreSQL cluster only.
\set ON_ERROR_STOP on
create role anon;
create role authenticated;
create role service_role;
create schema private;
create schema auth;
create schema vault;
create function auth.role() returns text language sql as $$select 'service_role'::text$$;
create table public.businesses(id uuid, owner_id uuid, slug text, is_published boolean);
create table public.business_items(id uuid, business_id uuid, name text, item_type text, price numeric,
  is_available boolean, description text, image_url text, media_urls jsonb);
create table private.facebook_user_authorizations(business_id uuid, user_id uuid, facebook_user_id text,
  selected_page_id text, authorized_at timestamptz, page_selected_at timestamptz, token_secret_id uuid);
create table vault.secrets(id uuid, updated_at timestamptz, secret text);
insert into public.businesses values ('ffb63b63-ecd0-4c34-8136-50af201c1f68',gen_random_uuid(),'dinos',true);
insert into public.business_items select '8921b7dc-fa38-4a76-a2a9-ce12e2531bb9',id,'King Kota','product',25,true,'Chips','photo','[]'::jsonb from public.businesses;
insert into private.facebook_user_authorizations select id,owner_id,'fixture','1420850784453881',
  '2026-12-13 19:52:11.813162+00',now(),gen_random_uuid() from public.businesses;
insert into vault.secrets select token_secret_id,now(),'fixture' from private.facebook_user_authorizations;
\ir ../../server/facebook/manual.sql
\ir ../../server/facebook/publication-history.sql
-- Model an existing active photo. No real Facebook requests.
update private.facebook_manual set phase='published',post_id='1420850784453881_122098678317584527',changed_at=greatest(now(),timestamptz '2026-12-14');
\ir ../../server/facebook/feed-reservation.sql
do $$
declare
  r private.facebook_manual%rowtype;
  stamp timestamptz;
  result jsonb;
  first_version uuid;
begin
  select * into strict r from private.facebook_manual;
  select authorized_at into strict stamp from private.facebook_user_authorizations;
  assert r.phase='published' and r.ad_format='standard';
  assert public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'remove',r.version,null,stamp) is null;
  assert public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'select_premium_v2',r.version,null,stamp) is null;
  -- A migrated photo must use the current removal reservation and acknowledgement.
  -- Hold the same post, version and grant as the rejected legacy call above.
  assert public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'remove_v2',r.version,null,stamp-interval '1 second') is null;
  result:=public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'remove_v2',r.version,null,stamp);
  assert result->>'phase'='removing' and result->>'format'='standard' and result->>'post'=r.post_id;
  assert (result->>'version')::uuid<>r.version;
  assert public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'remove_v2',r.version,null,stamp) is null;
  result:=public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'ack',(result->>'version')::uuid,null,stamp);
  assert result->>'phase'='deleted';
  result:=public.facebook_manual_confirm_absent(r.business_id,r.owner_id,r.page_id,r.item_id,(result->>'version')::uuid,r.post_id,stamp);
  assert result->>'phase'='unpublished';
  assert (select ad_format='standard' from private.facebook_publication_history);
  first_version:=(result->>'version')::uuid;
  assert public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'publish',first_version,null,stamp) is null;
  assert public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'publish_feed_v1',first_version,null,stamp) is null;
  assert public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'publish_premium_v2',first_version,null,stamp) is null;
  assert public.facebook_manual_step(r.business_id,gen_random_uuid(),r.page_id,r.item_id,'select_premium_v2',first_version,null,stamp) is null;
  assert (select version=first_version and phase='unpublished' and ad_format='standard' from private.facebook_manual);
  result:=public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'publish_standard_v2',first_version,null,stamp);
  assert result->>'phase'='publishing' and result->'product'->>'name'='King Kota';
  assert public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'publish_standard_v2',first_version,null,stamp) is null;
  result:=public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'cancel',(result->>'version')::uuid,null,stamp);
  result:=public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'select_premium_v2',(result->>'version')::uuid,null,stamp);
  assert result->>'format'='premium';
  result:=public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'publish_premium_v2',(result->>'version')::uuid,null,stamp);
  assert result->>'phase'='publishing';
  result:=public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'record',(result->>'version')::uuid,'1420850784453881_200',stamp);
  result:=public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'verified',(result->>'version')::uuid,null,stamp);
  assert result->>'phase'='published' and result->>'format'='premium';
  result:=public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'remove_v2',(result->>'version')::uuid,null,stamp);
  result:=public.facebook_manual_step(r.business_id,r.owner_id,r.page_id,r.item_id,'ack',(result->>'version')::uuid,null,stamp);
  assert result->>'phase'='deleted';
  result:=public.facebook_manual_confirm_absent(r.business_id,r.owner_id,r.page_id,r.item_id,(result->>'version')::uuid,result->>'post',stamp);
  assert result->>'phase'='unpublished';
  assert (select count(distinct ad_format)=2 from private.facebook_publication_history);
  assert (select ad_format='premium' and post_id is null from private.facebook_manual);
  assert not has_function_privilege('authenticated','public.facebook_manual_step(uuid,uuid,text,uuid,text,uuid,text,timestamptz)','execute');
end $$;
