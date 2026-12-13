-- Apply once after manual.sql. Installation changes no existing publication.
begin;
create function public.facebook_manual_confirm_present(
  p_business uuid,p_owner uuid,p_page text,p_item uuid,p_version uuid,p_post text,p_authorized timestamptz
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  current_record jsonb;
  new_version uuid;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Server only'; end if;
  -- Reuse the original owner/account/Page/product checks and acquire the same row lock.
  current_record := public.facebook_manual_step(p_business,p_owner,p_page,p_item,'status',null,null,null);
  if current_record is null or current_record->>'phase' is distinct from 'deleted'
    or (current_record->>'stamp')::timestamptz is distinct from p_authorized then return null; end if;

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
