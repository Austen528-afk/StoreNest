-- The receiver HTTP suite has already committed one historical receipt.
\ir ../../supabase/migrations/20261210140000_development_eft_detection.sql
create role test_detection_worker login;
grant eft_detection_worker to test_detection_worker;
do $$
declare
  role_name text;
begin
  assert (select count(*) = 1 from storenest_private.development_eft_detection_history
    where provider = 'local-test' and detection_state = 'detected' and attempts = 1);
  foreach role_name in array array['anon','authenticated','service_role','eft_dev_ingestor'] loop
    assert not has_table_privilege(role_name,'storenest_private.development_eft_detection_history','select');
    assert not has_table_privilege(role_name,'storenest_private.development_eft_detections','insert,update,delete,select');
    assert not has_function_privilege(role_name,'storenest_private.retry_development_eft_detections()','execute');
    assert not has_function_privilege(role_name,'storenest_private.detect_development_eft(text,text)','execute');
  end loop;
  assert not pg_has_role('authenticator','eft_detection_reader','member');
  assert not pg_has_role('authenticator','eft_detection_worker','member');
end $$;
set role eft_detection_reader;
select transaction_id, settlement_status, detection_state, attempts from storenest_private.development_eft_detection_history;
reset role;
