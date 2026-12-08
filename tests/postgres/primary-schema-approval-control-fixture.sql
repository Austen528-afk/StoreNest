-- TEST ONLY. Reproduce Primary's approval-maintenance gate structure
-- without copying any rows or secrets from production.
CREATE TABLE IF NOT EXISTS private.approval_operation_control(
 singleton boolean PRIMARY KEY CHECK (singleton),
 writes_enabled boolean NOT NULL DEFAULT false,
 changed_at timestamptz,
 changed_by text,
 reason text
);
INSERT INTO private.approval_operation_control(singleton,writes_enabled,reason)
VALUES (true,false,'synthetic CI approval maintenance state')
ON CONFLICT (singleton) DO NOTHING;
CREATE OR REPLACE FUNCTION private.approval_operation_writes_enabled()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE v_enabled boolean;
BEGIN
 SELECT c.writes_enabled INTO v_enabled
 FROM private.approval_operation_control c
 WHERE c.singleton IS TRUE FOR SHARE;
 RETURN coalesce(v_enabled,false);
END
$function$;
REVOKE ALL ON FUNCTION private.approval_operation_writes_enabled() FROM PUBLIC,anon,authenticated,service_role;
