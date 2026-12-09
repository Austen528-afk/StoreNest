-- A business owner can see their own Facebook authorization status.
-- No provider tokens or stored secret references are exposed.
create or replace function public.facebook_oauth_connection_status(p_business_id uuid)
returns table(is_authorized boolean, authorized_at timestamptz)
language plpgsql security definer set search_path=''
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.businesses b
    where b.id=p_business_id and b.owner_id=auth.uid()
  ) then
    raise exception using errcode='42501', message='Business owner access required';
  end if;
  return query select (a.business_id is not null),a.authorized_at
  from (select p_business_id as id) x
  left join private.facebook_user_authorizations a
    on a.business_id=x.id and a.user_id=auth.uid();
end $$;
revoke all on function public.facebook_oauth_connection_status(uuid) from public, anon;
grant execute on function public.facebook_oauth_connection_status(uuid) to authenticated;
