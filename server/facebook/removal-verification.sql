-- Apply once after manual.sql. Installation changes no existing publication.
begin;
create function public.facebook_manual_confirm_present(
  p_business uuid,p_owner uuid,p_page text,p_item uuid,p_version uuid,p_post text,p_authorized timestamptz
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  new_version uuid;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Server only'; end if;
  -- Lock the ledger and its live ownership/authorization dependencies together.
  -- A fresh request stamp alone cannot distinguish a reconnect to the same Page.
  -- OAuth token rotation locks the authorization row before touching Vault.
  perform 1
    from private.facebook_manual m
    join public.businesses b on b.id=m.business_id and b.owner_id=m.owner_id
    join public.business_items i on i.business_id=b.id and i.id=m.item_id and i.item_type='product'
    join private.facebook_user_authorizations a on a.business_id=b.id and a.user_id=b.owner_id
      and a.facebook_user_id=m.account_id and a.selected_page_id=m.page_id
    join vault.secrets s on s.id=a.token_secret_id
    where m.business_id=p_business and m.owner_id=p_owner and m.page_id=p_page and m.item_id=p_item
      and m.phase='deleted' and m.version=p_version and m.post_id=p_post
      and a.authorized_at=p_authorized and a.authorized_at<=m.changed_at
      and a.page_selected_at<=m.changed_at and s.updated_at<=m.changed_at
      and length(s.secret)>0
    for update of m for share of b,i,a;
  if not found then return null; end if;

  -- Only a separate, positively verified read can restore the existing post.
  -- Do not mistake the immediate read after DELETE for evidence of a failed removal.
  update private.facebook_manual set phase='published',version=gen_random_uuid(),changed_at=now()
    where business_id=p_business and owner_id=p_owner and page_id=p_page and item_id=p_item
      and phase='deleted' and post_id=p_post and version=p_version
      and changed_at <= now()-interval '60 seconds'
    returning version into new_version;
  if not found then return null; end if;
  return jsonb_build_object('phase','published','version',new_version,'post',p_post);
end $$;
revoke all on function public.facebook_manual_confirm_present(uuid,uuid,text,uuid,uuid,text,timestamptz)
  from public,anon,authenticated;
grant execute on function public.facebook_manual_confirm_present(uuid,uuid,text,uuid,uuid,text,timestamptz)
  to service_role;
commit;
