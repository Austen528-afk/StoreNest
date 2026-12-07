-- Test-only compatibility bootstrap. Runs exclusively inside the ephemeral CI PostgreSQL service.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE authenticator NOLOGIN;
CREATE SCHEMA auth;
CREATE SCHEMA storage;
CREATE SCHEMA vault;
CREATE SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, phone text, raw_user_meta_data jsonb DEFAULT '{}'::jsonb, raw_app_meta_data jsonb DEFAULT '{}'::jsonb);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(pg_catalog.current_setting('request.jwt.claim.sub',true),'')::uuid;
$$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(pg_catalog.current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb);
$$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT nullif(pg_catalog.current_setting('request.jwt.claim.role',true),'');
$$;
CREATE TABLE storage.buckets (id text PRIMARY KEY,name text NOT NULL,public boolean NOT NULL DEFAULT false,file_size_limit bigint,allowed_mime_types text[]);
CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text REFERENCES storage.buckets(id),name text NOT NULL,owner text,metadata jsonb,created_at timestamptz DEFAULT now());
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array(name,'/'); $$;
CREATE TABLE vault.secrets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),name text,secret text,description text);
CREATE FUNCTION vault.create_secret(p_secret text,p_name text,p_description text,p_key_id uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql AS $$ DECLARE v_id uuid:=gen_random_uuid(); BEGIN INSERT INTO vault.secrets(id,name,secret,description) VALUES(v_id,p_name,p_secret,p_description); RETURN v_id; END $$;
CREATE FUNCTION vault.update_secret(p_id uuid,p_secret text,p_name text,p_description text,p_key_id uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql AS $$ BEGIN UPDATE vault.secrets SET secret=p_secret,name=p_name,description=p_description WHERE id=p_id; RETURN p_id; END $$;

-- Existing legacy order table predates the checked-in migration history.
-- Recreated only in this disposable integration database.

-- Supabase Realtime publication exists in hosted Supabase; emulate it only in CI.
CREATE PUBLICATION supabase_realtime;
