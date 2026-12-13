-- Local disconnect only. Do not revoke Meta permissions shared by other businesses.
create or replace function public.facebook_server_disconnect(p_business_id uuid, p_user_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare secret_ref uuid;
begin
  if auth.role() is distinct from 'service_role' or not exists(
    select 1 from public.businesses where id=p_business_id and owner_id=p_user_id
  ) then raise exception using errcode='42501',message='Business owner required'; end if;

  -- Lock pending callbacks before the authorization, in the same order as finish.
  update private.facebook_oauth_attempts set expires_at=now()-interval '1 second'
    where business_id=p_business_id and user_id=p_user_id and consumed_at is null and expires_at>=now();
  delete from private.facebook_user_authorizations
    where business_id=p_business_id and user_id=p_user_id returning token_secret_id into secret_ref;
  if secret_ref is not null and not exists(
    select 1 from private.facebook_user_authorizations where token_secret_id=secret_ref
  ) and not exists(select 1 from private.facebook_api_configuration where secret_id=secret_ref) then
    delete from vault.secrets where id=secret_ref;
  end if;
  return true;
end $$;
revoke all on function public.facebook_server_disconnect(uuid,uuid) from public,anon,authenticated;
grant execute on function public.facebook_server_disconnect(uuid,uuid) to service_role;
