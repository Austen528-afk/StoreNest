#!/usr/bin/env bash
# Disposable PostgreSQL + PostgREST only; the fixture creates roles and synthetic orders.
set -euo pipefail
[[ "${PGHOST:-}" == "127.0.0.1" && -n "${PGDATABASE:-}" ]]
psql -X -v ON_ERROR_STOP=1 -f tests/postgres/eft-receiver.sql
export PGRST_DB_URI="postgres://authenticator@127.0.0.1:${PGPORT:?}/${PGDATABASE}"
export PGRST_DB_ANON_ROLE=anon PGRST_SERVER_HOST=127.0.0.1 PGRST_SERVER_PORT=54331
export PGRST_JWT_SECRET="$(node -p 'require("crypto").randomBytes(40).toString("hex")')"
postgrest >/dev/null 2>&1 &
server_pid=$!
trap 'kill "$server_pid" 2>/dev/null || true' EXIT
for i in {1..50}; do
  kill -0 "$server_pid"
  if curl --silent --fail --max-time 1 http://127.0.0.1:54331/ >/dev/null; then break; fi
  sleep .1
done
node tests/postgres/eft-receiver-http.cjs
psql -X -1 -v ON_ERROR_STOP=1 -f tests/postgres/eft-detection.sql
psql -X -1 -v ON_ERROR_STOP=1 -f tests/postgres/eft-matching.sql
node tests/postgres/eft-simulator-http.cjs
