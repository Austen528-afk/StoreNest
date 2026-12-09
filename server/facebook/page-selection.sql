-- Store a selected Facebook Page separately for each StoreNest business.
-- User tokens remain only in Vault; no tokens or Vault IDs are exposed to business owners.
alter table private.facebook_user_authorizations
  add column if not exists selected_page_id text,
  add column if not exists selected_page_name text,
  add column if not exists page_selected_at timestamptz;

create or replace function public.facebook_page_server_context(p_business_id uuid, p_user_id uuid)
returns table(access_token text, selected_page_id text, selected_page_name text)
language plpgsql security definer set search_path=''
as $$
begin
  if auth.role() <> 'service_role' then
    raise exception using errcode='42501', message='Service access required';
  end if;
  return query
    select s.decrypted_secret, a.selected_page_id, a.selected_page_name
    from private.facebook_user_authorizations a
    join public.businesses b on b.id=a.business_id and b.owner_id=p_user_id
    join vault.decrypted_secrets s on s.id=a.token_secret_id
    where a.business_id=p_business_id and a.user_id=p_user_id;
end $$;
revoke all on function public.facebook_page_server_context(uuid,uuid) from public,anon,authenticated;
grant execute on function public.facebook_page_server_context(uuid,uuid) to service_role;

create or replace function public.facebook_page_server_select(
  p_business_id uuid, p_user_id uuid, p_page_id text, p_page_name text
) returns boolean
language plpgsql security definer set search_path=''
as $$
begin
  if auth.role() <> 'service_role' then
    raise exception using errcode='42501',message='Service access required';
  end if;
  if p_page_id !~ '^[0-9]{1,40}$' or length(trim(p_page_name)) not between 1 and 200 then
    raise exception using errcode='22023',message='Invalid Facebook Page';
  end if;
  update private.facebook_user_authorizations a
  set selected_page_id=p_page_id,
      selected_page_name=trim(p_page_name),
      page_selected_at=now()
  where a.business_id=p_business_id and a.user_id=p_user_id
    and exists(select 1 from public.businesses b where b.id=a.business_id and b.owner_id=p_user_id);
  if not found then raise exception using errcode='42501',message='Business authorization required'; end if;
  return true;
end $$;
revoke all on function public.facebook_page_server_select(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.facebook_page_server_select(uuid,uuid,text,text) to service_role;

create or replace function public.facebook_oauth_connection_status(p_business_id uuid)
returns table(is_authorized boolean, authorized_at timestamptz, selected_page_id text, selected_page_name text)
language plpgsql security definer set search_path=''
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.businesses b where b.id=p_business_id and b.owner_id=auth.uid()
  ) then
    raise exception using errcode='42501',message='Business owner access required';
  end if;
  return query
    select a.business_id is not null, a.authorized_at, a.selected_page_id, a.selected_page_name
    from (select p_business_id as id) x
    left join private.facebook_user_authorizations a
      on a.business_id=x.id and a.user_id=auth.uid();
end $$;
revoke all on function public.facebook_oauth_connection_status(uuid) from public,anon;
grant execute on function public.facebook_oauth_connection_status(uuid) to authenticated;
