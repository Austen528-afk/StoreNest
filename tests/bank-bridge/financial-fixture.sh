#!/usr/bin/env bash
# Reproduce the existing booking-full-migrations job's application and historical financial schema.
set -euo pipefail
[[ "$PGHOST" == 127.0.0.1 && "$PGDATABASE" == bridge_step4_dev && "$PGPORT" == 55432 ]]
apply() { psql -X --no-password -v ON_ERROR_STOP=1 -f "$1" >/dev/null; }
apply tests/postgres/booking-full-migration-bootstrap.sql
deferred=()
for file in supabase/migrations/*.sql; do
  case "${file##*/}" in
    20261105150236_*) apply tests/postgres/booking-order-legacy-base.sql ;;
    20261128233000_*|20261129010000_*|20261129130000_*|20261129193000_*|20261203150000_*|20261207170000_*|20261210120000_*|20261210130000_*|20261210140000_*|20261210150000_*)
      deferred+=("$file"); continue ;;
  esac
  apply "$file"
done
for fixture in booking-hq-approval-fixture primary-schema-drift-fixture primary-schema-legacy-objects-fixture primary-schema-function-grants-fixture primary-schema-table-grants-fixture primary-financial-historical-before-paystack; do
  apply "tests/postgres/$fixture.sql"
done
for file in "${deferred[@]}"; do apply "$file"; done
apply tests/postgres/primary-financial-historical-after-paystack.sql
