-- Facebook OAuth authorization state and encrypted user tokens.
-- Apply to Primary before enabling the Facebook OAuth handler.
create table if not exists private.facebook_oauth_attempts (
  state_hash text primary key,
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id uuid not null,
  expires_at timestamptz not null,
  consumed_at timestamptz
);
create table if not exists private.facebook_user_authorizations (
  business_id uuid primary key references public.businesses(id) on delete cascade,
  user_id uuid not null,
  facebook_user_id text not null,
  token_secret_id uuid not null,
  authorized_at timestamptz not null default now()
);
alter table private.facebook_oauth_attempts enable row level security;
alter table private.facebook_user_authorizations enable row level security;
revoke all on private.facebook_oauth_attempts from public, anon, authenticated;
revoke all on private.facebook_user_authorizations from public, anon, authenticated;

create or replace function public.facebook_oauth_begin(p_business_id uuid, p_state_hash text)
returns table(meta_app_id text, oauth_redirect_url text)
language plpgsql security definer set search_path = ''
as $$
begin
 if auth.uid() is null or not exists (
   select 1 from public.businesses b where b.id=p_business_id and b.owner_id=auth.uid()
 ) then
   raise exception using errcode='42501', message='Business owner access required';
 end if;
 if p_state_hash !~ '^[0-9a-f]{64}$' then
   raise exception using errcode='22023', message='Invalid state';
 end if;
 if not exists(select 1 from private.facebook_api_configuration c
   join vault.secrets s on s.id=c.secret_id
   where c.singleton=true and c.meta_app_id is not null) then
   raise exception using errcode='22023', message='Meta credentials not configured';
 end if;
 insert into private.facebook_oauth_attempts(state_hash,business_id,user_id,expires_at)
 values(p_state_hash,p_business_id,auth.uid(),now()+interval '10 minutes');
 return query select c.meta_app_id,
 'https://storenest-eight.vercel.app/api/facebook/oauth/callback'::text
 from private.facebook_api_configuration c where c.singleton=true;
end $$;

create or replace function public.facebook_oauth_credentials()
returns table(meta_app_id text, meta_app_secret text, oauth_redirect_url text)
language plpgsql security definer set search_path=''
as $$
begin
 if auth.role() <> 'service_role' then
   raise exception using errcode='42501', message='Service access required';
 end if;
 return query select c.meta_app_id,s.decrypted_secret,
 'https://storenest-eight.vercel.app/api/facebook/oauth/callback'::text
 from private.facebook_api_configuration c
 join vault.decrypted_secrets s on s.id=c.secret_id
 where c.singleton=true;
end $$;

create or replace function public.facebook_oauth_validate(p_state_hash text)
returns boolean
language plpgsql security definer set search_path=''
as $$
begin
 if auth.role() <> 'service_role' then
   raise exception using errcode='42501',message='Service access required';
 end if;
 return exists(
   select 1 from private.facebook_oauth_attempts a
   join public.businesses b on b.id=a.business_id and b.owner_id=a.user_id
   where a.state_hash=p_state_hash
     and a.consumed_at is null and a.expires_at>now()
 );
end $$;
revoke all on function public.facebook_oauth_validate(text) from public,anon,authenticated;
grant execute on function public.facebook_oauth_validate(text) to service_role;

create or replace function public.facebook_oauth_finish(
 p_state_hash text, p_fb_user_id text, p_access_token text
) returns boolean
language plpgsql security definer set search_path=''
as $$
declare v_attempt private.facebook_oauth_attempts%rowtype;
        v_secret_id uuid;
begin
 if auth.role() <> 'service_role' then
   raise exception using errcode='42501', message='Service access required';
 end if;
 if p_state_hash !~ '^[0-9a-f]{64}$'
    or p_fb_user_id !~ '^[0-9]{1,40}$'
    or length(p_access_token) < 15 or length(p_access_token)>4096 then
   raise exception using errcode='22023', message='Invalid OAuth response';
 end if;
 select * into v_attempt from private.facebook_oauth_attempts
 where state_hash=p_state_hash for update;
 if not found or v_attempt.consumed_at is not null or v_attempt.expires_at<now()
 or not exists(select 1 from public.businesses b where b.id=v_attempt.business_id and b.owner_id=v_attempt.user_id)
 then raise exception using errcode='42501', message='OAuth state invalid or expired';
 end if;
 update private.facebook_oauth_attempts set consumed_at=now() where state_hash=p_state_hash;
 select token_secret_id into v_secret_id
 from private.facebook_user_authorizations
 where business_id=v_attempt.business_id for update;
 if v_secret_id is null then
   v_secret_id := vault.create_secret(p_access_token);
 else
   perform vault.update_secret(v_secret_id,p_access_token);
 end if;
 insert into private.facebook_user_authorizations
 (business_id,user_id,facebook_user_id,token_secret_id,authorized_at)
 values(v_attempt.business_id,v_attempt.user_id,p_fb_user_id,v_secret_id,now())
 on conflict(business_id) do update set user_id=excluded.user_id,
 facebook_user_id=excluded.facebook_user_id,
 token_secret_id=excluded.token_secret_id,authorized_at=excluded.authorized_at;
 return true;
end $$;

revoke all on function public.facebook_oauth_begin(uuid,text) from public,anon;
grant execute on function public.facebook_oauth_begin(uuid,text) to authenticated;
revoke all on function public.facebook_oauth_credentials() from public,anon,authenticated;
grant execute on function public.facebook_oauth_credentials() to service_role;
revoke all on function public.facebook_oauth_finish(text,text,text) from public,anon,authenticated;
grant execute on function public.facebook_oauth_finish(text,text,text) to service_role;
