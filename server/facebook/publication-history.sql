-- Apply once after removal-verification.sql, before enabling the new handler.
-- Existing posts remain active until the server verifies their absence.
begin;
create table private.facebook_publication_history (
  post_id text primary key,
  business_id uuid not null,
  owner_id uuid not null,
  account_id text not null,
  page_id text not null,
  item_id uuid not null,
  previous_phase text not null,
  previous_version uuid not null unique,
  previous_changed_at timestamptz not null,
  removal_verified_at timestamptz not null default now()
);
alter table private.facebook_publication_history enable row level security;
revoke all on private.facebook_publication_history from public, anon, authenticated, service_role;

-- Cover in-flight requests from the earlier handler too. The active URL is
-- derived from post_id. The archived Page and post IDs retain the historical link.
create function private.facebook_archive_post() returns trigger
language plpgsql set search_path='' as $$
begin
  if old.post_id is not null and new.post_id is null then
    insert into private.facebook_publication_history
      (post_id,business_id,owner_id,account_id,page_id,item_id,previous_phase,previous_version,previous_changed_at)
    values (old.post_id,old.business_id,old.owner_id,old.account_id,old.page_id,old.item_id,
            old.phase,old.version,old.changed_at);
  elsif new.post_id is not null and exists (
    select 1 from private.facebook_publication_history where post_id=new.post_id
  ) then
    raise exception 'Previously removed Facebook post';
  end if;
  return new;
end $$;
revoke all on function private.facebook_archive_post() from public, anon, authenticated, service_role;
create trigger facebook_archive_post before update of post_id on private.facebook_manual
  for each row when (old.post_id is distinct from new.post_id)
  execute function private.facebook_archive_post();

create function public.facebook_manual_confirm_absent(
  p_business uuid,p_owner uuid,p_page text,p_item uuid,p_version uuid,p_post text,p_authorized timestamptz
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  new_version uuid;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Server only'; end if;
  -- Never clear a replacement post or reconcile across a change of owner or grant.
  perform 1 from private.facebook_manual m
    join public.businesses b on b.id=m.business_id and b.owner_id=m.owner_id
    join public.business_items i on i.business_id=b.id and i.id=m.item_id and i.item_type='product'
    join private.facebook_user_authorizations a on a.business_id=b.id and a.user_id=b.owner_id
      and a.facebook_user_id=m.account_id and a.selected_page_id=m.page_id
    join vault.secrets s on s.id=a.token_secret_id
    where m.business_id=p_business and m.owner_id=p_owner and m.page_id=p_page and m.item_id=p_item
      and m.version=p_version and m.post_id=p_post and a.authorized_at=p_authorized
      and (m.phase in ('published','deleted') or
        (m.phase='removing' and m.changed_at<=now()-interval '60 seconds'))
      and a.authorized_at<=m.changed_at and a.page_selected_at<=m.changed_at
      and s.updated_at<=m.changed_at and length(s.secret)>0
    for update of m for share of b,i,a;
  if not found then return null; end if;

  update private.facebook_manual set phase='unpublished',post_id=null,version=gen_random_uuid(),changed_at=now()
    where business_id=p_business and owner_id=p_owner and page_id=p_page and item_id=p_item
      and version=p_version and post_id=p_post returning version into new_version;
  if not found then return null; end if;
  return jsonb_build_object('phase','unpublished','version',new_version,'post',null);
end $$;
revoke all on function public.facebook_manual_confirm_absent(uuid,uuid,text,uuid,uuid,text,timestamptz)
  from public,anon,authenticated;
grant execute on function public.facebook_manual_confirm_absent(uuid,uuid,text,uuid,uuid,text,timestamptz)
  to service_role;
commit;
