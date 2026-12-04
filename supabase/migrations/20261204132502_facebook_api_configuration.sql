-- StoreNest Meta app credentials: platform-admin-only configuration in Supabase Vault.
-- OAuth callback is reserved for the next implementation step; OAuth is not activated here.

create table if not exists private.facebook_api_configuration (
  singleton boolean primary key default true check (singleton),
  meta_app_id text,
  secret_id uuid,
  updated_at timestamptz not null default pg_catalog.now(),
  constraint facebook_api_configuration_meta_app_id_valid
    check (meta_app_id is null or meta_app_id ~ '^[0-9]{5,30}$')
);

alter table private.facebook_api_configuration enable row level security;
revoke all on table private.facebook_api_configuration from public, anon, authenticated, service_role;

create or replace function public.get_facebook_api_configuration_status()
returns table (is_configured boolean, meta_app_id text, oauth_redirect_url text)
language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null or not exists (
    select 1 from private.platform_admin_users as admin_user
    where admin_user.user_id = v_user_id
  ) then
    raise exception using errcode = '42501', message = 'Platform administrator access required.';
  end if;

  return query
  select
    configuration.meta_app_id is not null
      and configuration.secret_id is not null
      and exists (select 1 from vault.secrets as stored_secret where stored_secret.id = configuration.secret_id),
    configuration.meta_app_id,
    'https://storenest-eight.vercel.app/api/facebook/oauth/callback'::text
  from (select 1) as singleton
  left join private.facebook_api_configuration as configuration on configuration.singleton = true;
end;
$function$;

create or replace function public.save_facebook_api_configuration(p_meta_app_id text, p_meta_app_secret text)
returns table (is_configured boolean, meta_app_id text, oauth_redirect_url text)
language plpgsql volatile security definer set search_path to ''
as $function$
declare
  v_user_id uuid := auth.uid();
  v_meta_app_id text := pg_catalog.btrim(p_meta_app_id);
  v_secret_id uuid;
begin
  if v_user_id is null or not exists (
    select 1 from private.platform_admin_users as admin_user
    where admin_user.user_id = v_user_id
  ) then
    raise exception using errcode = '42501', message = 'Platform administrator access required.';
  end if;

  if v_meta_app_id is null or v_meta_app_id !~ '^[0-9]{5,30}$' then
    raise exception using errcode = '22023', message = 'Enter a valid Meta App ID.';
  end if;
  if p_meta_app_secret is not null and (
    pg_catalog.length(p_meta_app_secret) > 4096
    or pg_catalog.btrim(p_meta_app_secret) = ''
  ) then
    raise exception using errcode = '22023', message = 'Enter a valid Meta App Secret.';
  end if;

  select case
      when exists (select 1 from vault.secrets as stored_secret where stored_secret.id = configuration.secret_id)
        then configuration.secret_id
      else null
    end
  into v_secret_id
  from private.facebook_api_configuration as configuration
  where configuration.singleton = true
  for update;

  if v_secret_id is null and (p_meta_app_secret is null or p_meta_app_secret = '') then
    raise exception using errcode = '22023', message = 'Enter the Meta App Secret to configure Facebook.';
  end if;

  if p_meta_app_secret is not null and p_meta_app_secret <> '' then
    if v_secret_id is null then
      v_secret_id := vault.create_secret(
        p_meta_app_secret, 'storenest_meta_app_secret', 'StoreNest Meta App Secret', null
      );
    else
      perform vault.update_secret(
        v_secret_id, p_meta_app_secret, 'storenest_meta_app_secret', 'StoreNest Meta App Secret', null
      );
    end if;
  end if;

  insert into private.facebook_api_configuration (singleton, meta_app_id, secret_id, updated_at)
  values (true, v_meta_app_id, v_secret_id, pg_catalog.now())
  on conflict (singleton) do update
    set meta_app_id = excluded.meta_app_id,
        secret_id = excluded.secret_id,
        updated_at = excluded.updated_at;

  return query
  select
    configuration.meta_app_id is not null
      and configuration.secret_id is not null
      and exists (select 1 from vault.secrets as stored_secret where stored_secret.id = configuration.secret_id),
    configuration.meta_app_id,
    'https://storenest-eight.vercel.app/api/facebook/oauth/callback'::text
  from private.facebook_api_configuration as configuration
  where configuration.singleton = true;
end;
$function$;

revoke all on function public.get_facebook_api_configuration_status() from public, anon;
revoke all on function public.save_facebook_api_configuration(text, text) from public, anon;
grant execute on function public.get_facebook_api_configuration_status() to authenticated;
grant execute on function public.save_facebook_api_configuration(text, text) to authenticated;
