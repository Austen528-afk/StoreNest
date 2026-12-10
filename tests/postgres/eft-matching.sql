\ir ../../supabase/migrations/20261210150000_development_eft_matching.sql
-- Development-only fixture binding, populated by an operator in local use.
insert into storenest_private.eft_dev_account_bindings
 values ('sim-test','fixture-account','TEST','TEST','TEST ONLY','TEST');
set role eft_match_reader;
select matching_outcome from storenest_private.development_eft_matching_history;
reset role;
do $$
declare r text;
begin
 foreach r in array array['anon','authenticated','service_role','eft_dev_ingestor','eft_detection_reader','eft_detection_worker'] loop
  assert not has_table_privilege(r,'storenest_private.development_eft_matching_history','select');
  assert not has_table_privilege(r,'storenest_private.eft_dev_account_bindings','insert,update,delete');
  assert not has_table_privilege(r,'storenest_private.eft_dev_payment_claims','insert,update,delete');
  assert not has_function_privilege(r,'storenest_private.match_development_credit(text,text)','execute');
 end loop;
end $$;
