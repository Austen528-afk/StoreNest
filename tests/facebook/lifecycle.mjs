// Run from repo root with @electric-sql/pglite. This isolated fixture never contacts Supabase.
import {PGlite} from '@electric-sql/pglite';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const db = new PGlite();
const owner='10000000-0000-4000-8000-000000000001',a='20000000-0000-4000-8000-000000000001',b='30000000-0000-4000-8000-000000000001';
await db.exec(`create schema auth; create schema vault;create schema private;
create role anon;create role authenticated;create role service_role;
create function auth.uid() returns uuid language sql as $$select '${owner}'::uuid$$;
create function auth.role() returns text language sql as $$select 'service_role'::text$$;
create table public.businesses(id uuid primary key,owner_id uuid);
insert into public.businesses values ('${a}','${owner}'),('${b}','${owner}');
create table private.facebook_api_configuration(singleton boolean,meta_app_id text,secret_id uuid);
create table vault.secrets(id uuid primary key default gen_random_uuid(),secret text);
create view vault.decrypted_secrets as select id,secret as decrypted_secret from vault.secrets;
create function vault.create_secret(text) returns uuid language sql as $$insert into vault.secrets(secret) values($1) returning id$$;
create function vault.update_secret(uuid,text) returns void language sql as $$update vault.secrets set secret=$2 where id=$1$$;
insert into private.facebook_api_configuration values(true,'12345',vault.create_secret('fixture'));`);
for(const path of ['server/facebook/oauth-schema.sql','server/facebook/oauth-status.sql','server/facebook/page-selection.sql','supabase/migrations/20261213142000_facebook_disconnect.sql'])await db.exec(fs.readFileSync(path,'utf8'));
const q=async sql=>(await db.query(sql)).rows[0];
async function connect(id,letter){
 const state=letter.repeat(64);
 await q(`select * from facebook_oauth_begin('${id}','${state}')`);
 assert.ok((await q(`select facebook_oauth_finish('${state}','123','synthetic-credential') ok`)).ok);
 await q(`select facebook_page_server_select('${id}','${owner}','123','Test')`);
}
await connect(a,'a');await connect(b,'b');
await assert.rejects(q(`select facebook_server_disconnect('${a}','${b}')`));
assert.equal((await q("select has_function_privilege('authenticated','facebook_server_disconnect(uuid,uuid)','execute') ok")).ok,false);
await q(`select facebook_server_disconnect('${a}','${owner}')`);
assert.equal((await q(`select * from facebook_oauth_connection_status('${a}')`)).is_authorized,false);
assert.equal((await q(`select * from facebook_page_selection_status('${b}')`)).selected_page_name,"Test");
assert.equal((await q("select count(*) n from vault.secrets")).n,2);
await connect(a,'c');
console.log("PASS isolated Postgres lifecycle, owner checks, permissions, cleanup, reconnect (Vault stub)");
await db.close();
