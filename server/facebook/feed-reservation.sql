-- Apply manually after publication-history.sql with publishing idle.
-- Preserve the function's signature, grants, ownership and all existing rows.
begin;
set local search_path = pg_catalog;
do $migration$
declare
  target regprocedure := 'public.facebook_manual_step(uuid,uuid,text,uuid,text,uuid,text,timestamptz)'::regprocedure;
  definition text;
  checksum text;
begin
  select pg_get_functiondef(oid), md5(prosrc) into strict definition, checksum
    from pg_proc where oid=target;
  -- Only patch the reviewed function in manual.sql. Stop on any drift.
  if checksum <> '3e72da062da94880c8e42193124b998c' then
    raise exception 'Unexpected facebook_manual_step revision. Review before applying.';
  end if;
  if exists (select 1 from private.facebook_manual where phase not in ('published','unpublished')) then
    raise exception 'Finish Facebook reconciliation before changing the publisher.';
  end if;
  -- Both the catalogue check and the transition must use the same new action.
  -- An old /photos client receives null before it can contact Facebook.
  execute replace(definition, $old$p_action='publish'$old$, $new$p_action='publish_feed_v1'$new$);
end
$migration$;
commit;
