-- Use only in a disposable empty PostgreSQL 16 database with psql -v ON_ERROR_STOP=1.
create schema auth;
create schema private;
create schema vault;
create table vault.secrets(id uuid primary key,secret text,updated_at timestamptz);
insert into vault.secrets values(gen_random_uuid(),'fixture',now()-interval '1 hour');
create role service_role;
create role authenticated;
create role anon;
create function auth.role() returns text language sql as $$select 'service_role'::text$$;
create table public.businesses(id uuid primary key,owner_id uuid,slug text,is_published boolean);
create table public.business_items(id uuid primary key,business_id uuid,item_type text,name text,price numeric,
  description text,image_url text,media_urls jsonb,is_available boolean);
create table private.facebook_user_authorizations(business_id uuid primary key,user_id uuid,facebook_user_id text,
  selected_page_id text, authorized_at timestamptz, page_selected_at timestamptz, token_secret_id uuid);
insert into public.businesses values('ffb63b63-ecd0-4c34-8136-50af201c1f68',gen_random_uuid(),'dinos',true);
insert into public.business_items select '8921b7dc-fa38-4a76-a2a9-ce12e2531bb9',id,'product','King Kota',
  25,'Chips','photo','[]',true from public.businesses;
insert into private.facebook_user_authorizations select id,owner_id,'test','1420850784453881',
  '2026-12-13 19:52:11.813162+00',now()-interval '1 hour',(select id from vault.secrets) from public.businesses;
\ir ../../server/facebook/manual.sql
\ir ../../server/facebook/removal-verification.sql
\ir ../../server/facebook/publication-history.sql

do $$
declare
  b uuid; o uuid; i uuid; v uuid; old_v uuid; stamp timestamptz; result jsonb;
  page text:='1420850784453881';
  op text;
begin
  select business_id,owner_id,item_id,version into strict b,o,i,v from private.facebook_manual;
  -- Keep the test independent of the machine clock after the pilot seed check.
  update private.facebook_user_authorizations set authorized_at=now()-interval '1 hour';
  select authorized_at into stamp from private.facebook_user_authorizations;
  assert not has_function_privilege('authenticated','public.facebook_manual_step(uuid,uuid,text,uuid,text,uuid,text,timestamptz)','execute');
  assert not has_function_privilege('authenticated','public.facebook_manual_confirm_present(uuid,uuid,text,uuid,uuid,text,timestamptz)','execute');
  assert not has_function_privilege('anon','public.facebook_manual_confirm_present(uuid,uuid,text,uuid,uuid,text,timestamptz)','execute');
  assert has_function_privilege('service_role','public.facebook_manual_confirm_present(uuid,uuid,text,uuid,uuid,text,timestamptz)','execute');
  assert not has_table_privilege('anon','private.facebook_manual','select');
  assert public.facebook_manual_step(b,gen_random_uuid(),page,i,'publish',v,null,stamp) is null;
  assert public.facebook_manual_step(b,o,'33',i,'publish',v,null,stamp) is null;
  assert public.facebook_manual_step(b,o,page,gen_random_uuid(),'publish',v,null,stamp) is null;
  assert public.facebook_manual_step(b,o,page,i,'publish',v,null,now()) is null;
  assert public.facebook_manual_step(b,o,page,i,'verified',v,null,stamp) is null;
  foreach op in array array['publish','cancel','publish','record','verified','remove','ack','absent','publish'] loop
    old_v:=v;
    result:=public.facebook_manual_step(b,o,page,i,op,v,page||'_123',stamp);
    assert result is not null;
    v:=(result->>'version')::uuid;
    assert v<>old_v;
    assert public.facebook_manual_step(b,o,page,i,op,old_v,null,stamp) is null;
    assert result->>'phase'=public.facebook_manual_step(b,o,page,i,'status',null,null,null)->>'phase';
    if op='publish' then
      assert result->'product'->>'name'='King Kota';
      assert public.facebook_manual_step(b,o,page,i,'publish',v,null,stamp) is null;
    elsif op='verified' then
      assert result->>'post'=page||'_123';
    elsif op='ack' then
      assert public.facebook_manual_confirm_present(b,o,page,i,v,page||'_123',stamp) is null;
      -- Advance the disposable fixture past the consistency window.
      update private.facebook_manual set changed_at=now()-interval '2 minutes';
      assert public.facebook_manual_confirm_present(b,o,page,i,v,page||'_999',stamp) is null;
      assert public.facebook_manual_confirm_present(b,gen_random_uuid(),page,i,v,page||'_123',stamp) is null;
      assert public.facebook_manual_confirm_present(b,o,page,i,v,page||'_123',now()) is null;
      assert public.facebook_manual_confirm_present(b,o,page,i,old_v,page||'_123',stamp) is null;
      -- A new stamp passed by a later request must not revive the old connection.
      update private.facebook_user_authorizations set authorized_at=now();
      assert public.facebook_manual_confirm_present(b,o,page,i,v,page||'_123',now()) is null;
      update private.facebook_user_authorizations set authorized_at=stamp,page_selected_at=now();
      assert public.facebook_manual_confirm_present(b,o,page,i,v,page||'_123',stamp) is null;
      update private.facebook_user_authorizations set page_selected_at=stamp,selected_page_id=null;
      assert public.facebook_manual_confirm_present(b,o,page,i,v,page||'_123',stamp) is null;
      update private.facebook_user_authorizations set selected_page_id=page,facebook_user_id='changed';
      assert public.facebook_manual_confirm_present(b,o,page,i,v,page||'_123',stamp) is null;
      update private.facebook_user_authorizations set facebook_user_id='test';
      update vault.secrets set updated_at=now();
      assert public.facebook_manual_confirm_present(b,o,page,i,v,page||'_123',stamp) is null;
      update vault.secrets set updated_at=stamp,secret=null;
      assert public.facebook_manual_confirm_present(b,o,page,i,v,page||'_123',stamp) is null;
      update vault.secrets set secret='fixture';
      update public.businesses set owner_id=gen_random_uuid();
      assert public.facebook_manual_confirm_present(b,o,page,i,v,page||'_123',stamp) is null;
      update public.businesses set owner_id=o;
      result:=public.facebook_manual_confirm_present(b,o,page,i,v,page||'_123',stamp);
      assert result->>'phase'='published' and result->>'post'=page||'_123';
      assert public.facebook_manual_confirm_present(b,o,page,i,v,page||'_123',stamp) is null;
      assert public.facebook_manual_step(b,o,page,i,'remove',v,null,stamp) is null;
      result:=public.facebook_manual_step(b,o,page,i,'remove',(result->>'version')::uuid,null,stamp);
      result:=public.facebook_manual_step(b,o,page,i,'ack',(result->>'version')::uuid,null,stamp);
      v:=(result->>'version')::uuid;
      assert v is not null;
    elsif op='absent' then
      assert result->>'post' is null and result->>'phase'='unpublished';
    end if;
  end loop;
  assert not has_table_privilege('authenticated','private.facebook_publication_history','select');
  assert not has_function_privilege('anon','public.facebook_manual_confirm_absent(uuid,uuid,text,uuid,uuid,text,timestamptz)','execute');
  assert has_function_privilege('service_role','public.facebook_manual_confirm_absent(uuid,uuid,text,uuid,uuid,text,timestamptz)','execute');
  assert (select count(*)=1 from private.facebook_publication_history where post_id=page||'_123');
  begin
    perform public.facebook_manual_step(b,o,page,i,'record',v,page||'_123',stamp);
    assert false, 'Archived ID was reused';
  exception when raise_exception then
    assert sqlerrm='Previously removed Facebook post';
  end;
  foreach op in array array['record','verified'] loop
    result:=public.facebook_manual_step(b,o,page,i,op,v,page||'_456',stamp);
    v:=(result->>'version')::uuid;
  end loop;
  assert result->>'phase'='published' and result->>'post'=page||'_456';
  assert public.facebook_manual_confirm_absent(b,o,page,i,v,page||'_123',stamp) is null;
  assert public.facebook_manual_confirm_absent(b,o,page,i,old_v,page||'_456',stamp) is null;
  assert public.facebook_manual_confirm_absent(b,gen_random_uuid(),page,i,v,page||'_456',stamp) is null;
  update private.facebook_user_authorizations set selected_page_id=null;
  assert public.facebook_manual_confirm_absent(b,o,page,i,v,page||'_456',stamp) is null;
  update private.facebook_user_authorizations set selected_page_id=page;
  update private.facebook_manual set changed_at=now()-interval '2 minutes';
  update private.facebook_user_authorizations set authorized_at=now();
  assert public.facebook_manual_confirm_absent(b,o,page,i,v,page||'_456',now()) is null;
  update private.facebook_user_authorizations set authorized_at=stamp;
  result:=public.facebook_manual_confirm_absent(b,o,page,i,v,page||'_456',stamp);
  assert result->>'phase'='unpublished' and result->>'post' is null;
  assert public.facebook_manual_confirm_absent(b,o,page,i,v,page||'_456',stamp) is null;
  v:=(result->>'version')::uuid;
  foreach op in array array['publish','record','verified','remove','ack'] loop
    result:=public.facebook_manual_step(b,o,page,i,op,v,page||'_789',stamp);
    v:=(result->>'version')::uuid;
    if op='remove' then
      assert public.facebook_manual_confirm_absent(b,o,page,i,v,page||'_789',stamp) is null;
    end if;
  end loop;
  result:=public.facebook_manual_confirm_absent(b,o,page,i,v,page||'_789',stamp);
  assert result->>'phase'='unpublished' and result->>'post' is null;
  assert (select count(*)=3 from private.facebook_publication_history);
  assert (select count(*)=1 from public.business_items where id=i and name='King Kota' and price=25);
  raise log 'PASS manual ledger';
end $$;
