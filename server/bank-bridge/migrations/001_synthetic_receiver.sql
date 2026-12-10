-- Deliberately outside Supabase's hosted migration directory.
begin;
do $$ begin
  if current_database() <> 'bridge_step4_dev' then raise exception 'Dedicated local development database required'; end if;
end $$;
create role bridge_owner nologin;
create role bridge_rx_local nologin;
create role bridge_admin_local nologin;
create role bridge_enroll_local nologin;
create schema bridge authorization bridge_owner;
set local role bridge_owner;
set local search_path = bridge, pg_catalog;
alter default privileges revoke execute on functions from public;

create table destinations(id uuid primary key, approved_at timestamptz not null default now());
create table devices(id uuid primary key, destination uuid not null references destinations,
  revoked_at timestamptz);
create table device_keys(fingerprint text primary key check(fingerprint ~ '^[0-9a-f]{64}$'),
  device uuid not null references devices, spki bytea not null check(fingerprint=encode(sha256(spki),'hex')),
  retired_at timestamptz);
create unique index one_current_key on device_keys(device) where retired_at is null;
create table challenges(token_hash text primary key check(token_hash ~ '^[0-9a-f]{64}$'),
  device uuid not null references devices, fingerprint text not null check(fingerprint ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null, closed_at timestamptz);
create table nonces(device uuid not null references devices, nonce text not null check(nonce ~ '^[0-9a-f]{32}$'),
  received_at timestamptz not null default clock_timestamp(), primary key(device,nonce));
create index nonce_rate on nonces(device,received_at);
create table evidence(receipt uuid primary key default gen_random_uuid(), device uuid not null references devices,
  evidence_id uuid not null, destination uuid not null references destinations,
  fingerprint text not null references device_keys, digest text not null check(digest ~ '^[0-9a-f]{64}$'),
  amount_cents bigint not null check(amount_cents between 1 and 9007199254740991),
  reference text check(reference ~ '^SN[0-9A-F]{14}$'), posted_at text not null, captured_at text not null,
  check(posted_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?Z$'
    and captured_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?Z$'),
  version integer not null default 1 check(version=1), parser_version integer not null default 1 check(parser_version=1),
  source text not null default 'android_notification' check(source='android_notification'),
  bank text not null default 'capitec' check(bank='capitec'), currency text not null default 'ZAR' check(currency='ZAR'),
  direction text not null default 'credit' check(direction='credit'),
  provenance text not null default 'synthetic_unverified' check(provenance='synthetic_unverified'),
  received_at timestamptz not null default clock_timestamp(), unique(device,evidence_id));
create table queue(receipt uuid primary key references evidence, queued_at timestamptz not null default now());
create table conflicts(receipt uuid references evidence, digest text check(digest ~ '^[0-9a-f]{64}$'),
  primary key(receipt,digest));
create table audit(id bigint generated always as identity primary key, event text not null,
  device uuid, detail text, at timestamptz not null default clock_timestamp());
do $$ declare t name; begin
  for t in select tablename from pg_tables where schemaname='bridge' loop
    execute format('alter table bridge.%I enable row level security',t);
  end loop;
end $$;

create function approve_destination() returns uuid language plpgsql security definer set search_path=bridge,pg_catalog,pg_temp as $$
declare dest uuid:=gen_random_uuid(); begin
 insert into destinations(id) values(dest);
 insert into audit(event,detail) values('destination_approved',dest::text);
 return dest;
end $$;

create function issue(dest uuid, fp text, hashed text, rotate uuid) returns uuid
language plpgsql security definer set search_path=bridge,pg_catalog,pg_temp as $$
declare d uuid:=coalesce(rotate,gen_random_uuid()); begin
 if rotate is null then insert into devices values(d,dest,null);
 else
   perform 1 from devices where id=d and destination=dest and revoked_at is null for update;
   if not found then raise exception 'Invalid rotation'; end if;
 end if;
 if exists(select from device_keys where fingerprint=fp) then raise exception 'Key already assigned'; end if;
 update challenges set closed_at=clock_timestamp() where device=d and closed_at is null;
 insert into challenges values(hashed,d,fp,clock_timestamp()+interval '3 minutes',null);
 insert into audit(event,device,detail) values('challenge_issued',d,fp);
 return d;
end $$;

create function redeem(hashed text,d uuid,dest uuid,fp text,der bytea) returns boolean
language plpgsql security definer set search_path=bridge,pg_catalog,pg_temp as $$
declare rotating boolean; begin
 perform 1 from devices where id=d and revoked_at is null and destination=dest for update;
 if not found or encode(sha256(der),'hex')<>fp then return false; end if;
 update challenges set closed_at=clock_timestamp() where token_hash=hashed and device=d and fingerprint=fp
   and closed_at is null and expires_at>clock_timestamp();
 if not found then return false; end if;
 update device_keys set retired_at=clock_timestamp() where device=d and retired_at is null;
 rotating:=found;
 insert into device_keys values(fp,d,der,null);
 insert into audit(event,device,detail) values(case when rotating then 'rotated' else 'enrolled' end,d,fp);
 return true;
exception when unique_violation then return false;
end $$;

create function revoke_device(d uuid) returns boolean language plpgsql security definer set search_path=bridge,pg_catalog,pg_temp as $$
begin
 update devices set revoked_at=clock_timestamp() where id=d and revoked_at is null;
 if not found then return false; end if;
 update challenges set closed_at=clock_timestamp() where device=d and closed_at is null;
 update device_keys set retired_at=clock_timestamp() where device=d and retired_at is null;
 insert into audit(event,device) values('revoked',d);
 return true;
end $$;
create function key_for(d uuid,fp text) returns bytea language sql stable security definer
set search_path=bridge,pg_catalog,pg_temp as $$
 select k.spki from device_keys k join devices v on v.id=k.device
 where v.id=d and k.fingerprint=fp and k.retired_at is null and v.revoked_at is null
$$;

create function accept(d uuid,fp text,ts bigint,n text,eid uuid,body_digest text,cents bigint,ref text,
 posted text,captured text) returns jsonb language plpgsql security definer set search_path=bridge,pg_catalog,pg_temp as $$
declare dest uuid; prior evidence%rowtype; r uuid; begin
 select destination into dest from devices where id=d and revoked_at is null for update;
 if not found or key_for(d,fp) is null or abs(extract(epoch from clock_timestamp())::numeric-ts)>300
 then return jsonb_build_object('status',401); end if;
 if exists(select from nonces where device=d and nonce=n) then return jsonb_build_object('status',401); end if;
 if (select count(*) from nonces where device=d and received_at>clock_timestamp()-interval '1 minute')>=120
 then return jsonb_build_object('status',429); end if;
 insert into nonces(device,nonce) values(d,n);
 select * into prior from evidence where device=d and evidence_id=eid;
 if found then
   if prior.digest=body_digest then return jsonb_build_object('status',200,'receipt',prior.receipt); end if;
   insert into conflicts values(prior.receipt,body_digest) on conflict do nothing;
   if found then insert into audit(event,device,detail) values('conflict',d,prior.receipt::text); end if;
   return jsonb_build_object('status',409);
 end if;
 insert into evidence(device,evidence_id,destination,fingerprint,digest,amount_cents,reference,posted_at,captured_at)
 values(d,eid,dest,fp,body_digest,cents,ref,posted,captured) returning receipt into r;
 insert into queue values(r,clock_timestamp());
 insert into audit(event,device,detail) values('received',d,r::text);
 return jsonb_build_object('status',202,'receipt',r);
end $$;
revoke all on schema bridge from public;
revoke all on all functions in schema bridge from public;
grant usage on schema bridge to bridge_rx_local,bridge_admin_local,bridge_enroll_local;
grant execute on function approve_destination(),issue(uuid,text,text,uuid),revoke_device(uuid) to bridge_admin_local;
grant execute on function redeem(text,uuid,uuid,text,bytea) to bridge_enroll_local;
grant execute on function key_for(uuid,text),accept(uuid,text,bigint,text,uuid,text,bigint,text,text,text) to bridge_rx_local;
commit;
