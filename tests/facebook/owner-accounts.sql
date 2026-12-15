-- Only in an empty, disposable PostgreSQL database. Vault here is a transaction stub.
create role authenticated;
create role anon;
create role service_role;
create schema private;
create schema auth;
create schema vault;
create table auth.users(id uuid primary key);
create function auth.role() returns text language sql as $$select 'service_role'::text$$;
create function auth.uid() returns uuid language sql as $$select '10000000-0000-0000-0000-000000000001'::uuid$$;
create table public.businesses(id uuid primary key, owner_id uuid);
create table vault.secrets(id uuid primary key default gen_random_uuid(), val text);
create view vault.decrypted_secrets as select id,val as decrypted_secret from vault.secrets;
create function vault.create_secret(text) returns uuid language sql as $$
  insert into vault.secrets(val) values ($1) returning id
$$;
create function vault.update_secret(uuid,text) returns void language sql as $$
  update vault.secrets set val=$2 where id=$1
$$;
create table private.facebook_api_configuration(singleton boolean,meta_app_id text,secret_id uuid);
insert into private.facebook_api_configuration values(true,'123456',vault.create_secret('app'));
\ir ../../server/facebook/oauth-schema.sql
\ir ../../server/facebook/owner-accounts.sql
do $$
declare
  u uuid:=auth.uid();
  other uuid:=gen_random_uuid();
  b uuid:=gen_random_uuid();
  b2 uuid:=gen_random_uuid();
  foreign_store uuid:=gen_random_uuid();
begin
  insert into auth.users values(u),(other);
  insert into public.businesses values(b,u),(b2,u),(foreign_store,other);
  for i in 1..7 loop
    perform public.facebook_oauth_begin(b,repeat(i::text,64));
  end loop;
  perform public.facebook_oauth_finish(repeat('1',64),'111',repeat('A',20));
  assert public.facebook_owner_add(repeat('2',64),'222',repeat('B',20))='added';
  assert public.facebook_owner_add(repeat('3',64),'333',repeat('C',20))='added';
  assert public.facebook_owner_add(repeat('4',64),'222',repeat('X',20))='duplicate';
  assert public.facebook_owner_add(repeat('5',64),'111',repeat('X',20))='duplicate';
  assert not public.facebook_oauth_validate(repeat('5',64));
  assert (select count(*) from public.facebook_owner_accounts(b2,u,null) where access_token is null)=3;
  assert (select count(*) from public.facebook_owner_accounts(foreign_store,other,null))=0;
  assert (select count(*) from public.facebook_owner_accounts(foreign_store,other,'222'))=0;
  assert (select access_token from public.facebook_owner_accounts(b,u,'222'))=repeat('B',20);
  assert not has_function_privilege('authenticated','public.facebook_owner_accounts(uuid,uuid,text)','EXECUTE');
  assert not has_table_privilege('anon','private.facebook_owner_accounts','SELECT');
  begin
    perform public.facebook_owner_accounts(b,other,null);
    raise exception 'foreign owner accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.facebook_owner_add(repeat('2',64),'444',repeat('X',20));
    raise exception 'replayed';
  exception when insufficient_privilege then null; end;
  begin
    perform public.facebook_oauth_finish(repeat('6',64),'222',repeat('X',20));
    raise exception 'primary replaced';
  exception when insufficient_privilege then null; end;
  assert (select access_token from public.facebook_owner_accounts(b,u,'111'))=repeat('A',20);
  assert (select count(*) from private.facebook_user_authorizations)=1;
  assert (select count(*) from vault.secrets)=4;
  update public.businesses set owner_id=other where id=b;
  begin
    perform public.facebook_owner_add(repeat('7',64),'555',repeat('X',20));
    raise exception 'ownership change ignored';
  exception when insufficient_privilege then null; end;
  delete from auth.users where id=u;
  assert (select count(*) from vault.secrets)=2;
end $$;
