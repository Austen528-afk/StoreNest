-- Run in a fresh disposable cluster. Build on the actual Step 2 checkout tests.
\ir eft-checkout-fixture.sql
\ir eft-checkout-assertions.sql
create role authenticator login noinherit;
create role service_role nologin bypassrls;
grant anon, authenticated to authenticator;
\ir ../../supabase/migrations/20261210130000_development_eft_events.sql
do $$ begin
  assert not has_function_privilege('anon','public.ingest_dev_eft_event(text,bigint,text)','execute');
  assert not has_function_privilege('authenticated','public.ingest_dev_eft_event(text,bigint,text)','execute');
  assert not has_table_privilege('authenticated','storenest_private.development_eft_events','insert');
  assert not has_table_privilege('eft_dev_ingestor','public.storefront_orders','update');
  assert not has_table_privilege('eft_dev_ingestor','storenest_private.expected_eft_payments','update');
end $$;
