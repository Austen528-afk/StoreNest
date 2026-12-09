-- Store a selected Facebook Page separately for each StoreNest business.
-- User tokens remain only in Vault; no tokens or Vault IDs are exposed to business owners.
alter table private.facebook_user_authorizations
  add column if not exists selected_page_id text,
  add column if not exists selected_page_name text,
  add column if not exists page_selected_at timestamptz;

-- Reauthorizing a Facebook account invalidates a previously selected Page until reverified.
create or replace function public.facebook_page_clear_on_reauth()
returns trigger language plpgsql set search_path='' as $$
begin
  new.selected_page_id := null;
  new.selected_page_name := null;
  new.page_selected_at := null;
  return new;
end $$;
drop trigger if exists facebook_page_clear_on_reauth on private.facebook_user_authorizations;
create trigger facebook_page_clear_on_reauth
before update of token_secret_id, facebook_user_id, authorized_at
on private.facebook_user_authorizations
for each row when (old.authorized_at is distinct from new.authorized_at)
execute function public.facebook_page_clear_on_reauth();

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

create or replace function public.facebook_page_selection_status(p_business_id uuid)
returns table(is_authorized boolean, selected_page_id text, selected_page_name text)
language plpgsql security definer set search_path=''
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.businesses b where b.id=p_business_id and b.owner_id=auth.uid()
  ) then
    raise exception using errcode='42501',message='Business owner access required';
  end if;
  return query
    select a.business_id is not null, a.selected_page_id, a.selected_page_name
    from (select p_business_id as id) x
    left join private.facebook_user_authorizations a
      on a.business_id=x.id and a.user_id=auth.uid();
end $$;
revoke all on function public.facebook_page_selection_status(uuid) from public,anon;
grant execute on function public.facebook_page_selection_status(uuid) to authenticated;
