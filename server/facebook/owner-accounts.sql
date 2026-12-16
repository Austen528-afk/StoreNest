-- Phase 2. Apply only after approval, before releasing the corresponding handlers.
-- Additional identities have no business/Page binding and cannot be used by publishing RPCs.
begin;
create table private.facebook_owner_accounts (
  user_id uuid not null references auth.users(id) on delete cascade,
  facebook_user_id text not null check (facebook_user_id ~ '^[0-9]{1,40}$'),
  token_secret_id uuid not null unique references vault.secrets(id),
  authorized_at timestamptz not null default now(),
  primary key (user_id, facebook_user_id)
);
alter table private.facebook_owner_accounts enable row level security;
revoke all on private.facebook_owner_accounts from public, anon, authenticated, service_role;

create function private.facebook_owner_cleanup() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from vault.secrets where id=old.token_secret_id;
  return old;
end $$;
revoke all on function private.facebook_owner_cleanup() from public, anon, authenticated;
create trigger facebook_owner_cleanup after delete on private.facebook_owner_accounts
for each row execute function private.facebook_owner_cleanup();

-- Legacy reconnect must never switch identities, even from an older dashboard.
-- An exception also rolls back the existing finish function's Vault update.
create function private.facebook_guard_identity() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.user_id is distinct from old.user_id or new.facebook_user_id is distinct from old.facebook_user_id then
    raise exception using errcode='42501',message='Use Connect another Facebook account';
  end if;
  return new;
end $$;
revoke all on function private.facebook_guard_identity() from public, anon, authenticated;
create trigger facebook_guard_identity before update of user_id,facebook_user_id on private.facebook_user_authorizations
for each row execute function private.facebook_guard_identity();

create function public.facebook_owner_add(p_state_hash text,p_fb_user_id text,p_access_token text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  attempt private.facebook_oauth_attempts%rowtype;
begin
  if auth.role() is distinct from 'service_role' or coalesce(p_fb_user_id,'') !~ '^[0-9]{1,40}$'
     or coalesce(length(p_access_token),0) not between 15 and 4096 then
    raise exception using errcode='42501',message='Invalid account request';
  end if;
  select * into attempt from private.facebook_oauth_attempts
    where state_hash=p_state_hash and consumed_at is null and expires_at>now() for update;
  if not found then raise exception using errcode='42501',message='Invalid state'; end if;
  perform 1 from public.businesses where id=attempt.business_id and owner_id=attempt.user_id for share;
  if not found then raise exception using errcode='42501',message='Owner required'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(attempt.user_id::text,0));
  update private.facebook_oauth_attempts set consumed_at=now() where state_hash=p_state_hash;
  if exists(select 1 from private.facebook_user_authorizations a join public.businesses b
      on b.id=a.business_id and b.owner_id=a.user_id
      where a.user_id=attempt.user_id and a.facebook_user_id=p_fb_user_id)
    or exists(select 1 from private.facebook_owner_accounts a
      where a.user_id=attempt.user_id and a.facebook_user_id=p_fb_user_id) then
    return 'duplicate';
  end if;
  insert into private.facebook_owner_accounts(user_id,facebook_user_id,token_secret_id)
    values(attempt.user_id,p_fb_user_id,vault.create_secret(p_access_token));
  return 'added';
end $$;

-- Directory calls never decrypt credentials. Resolve only one requested, owned token for Graph.
create function public.facebook_owner_accounts(p_business_id uuid,p_user_id uuid,p_account text)
returns table(account_id text,access_token text)
language plpgsql security definer set search_path = '' as $$
begin
  if auth.role() is distinct from 'service_role' or not exists(
      select 1 from public.businesses where id=p_business_id and owner_id=p_user_id) then
    raise exception using errcode='42501',message='Owner required';
  end if;
  return query
    with identities as (
      select a.facebook_user_id,a.token_secret_id,a.authorized_at
      from private.facebook_user_authorizations a join public.businesses b
        on b.id=a.business_id and b.owner_id=a.user_id where a.user_id=p_user_id
      union all
      select a.facebook_user_id,a.token_secret_id,a.authorized_at
      from private.facebook_owner_accounts a where a.user_id=p_user_id
    )
    select distinct on (i.facebook_user_id) i.facebook_user_id,
      case when p_account is not null then
        (select s.decrypted_secret from vault.decrypted_secrets s where s.id=i.token_secret_id)
      end
    from identities i where p_account is null or i.facebook_user_id=p_account
    order by i.facebook_user_id,i.authorized_at desc;
end $$;
revoke all on function public.facebook_owner_add(text,text,text), public.facebook_owner_accounts(uuid,uuid,text)
  from public,anon,authenticated;
grant execute on function public.facebook_owner_add(text,text,text), public.facebook_owner_accounts(uuid,uuid,text)
  to service_role;
commit;
