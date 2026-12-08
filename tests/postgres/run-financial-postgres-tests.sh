#!/usr/bin/env bash
set -euo pipefail

psql --no-password --set=ON_ERROR_STOP=1 --file=tests/postgres/storefront-financial-baseline.sql
psql --no-password --set=ON_ERROR_STOP=1 --file=supabase/migrations/20261106145609_order_collection_pin_verification.sql
psql --no-password --set=ON_ERROR_STOP=1 --file=supabase/migrations/20261128233000_card_financial_ledger_and_atomic_reconciliation.sql
psql --no-password --set=ON_ERROR_STOP=1 --file=supabase/migrations/20261129010000_fix_cash_confirmation_updated_at_ambiguity.sql
psql --no-password --set=ON_ERROR_STOP=1 --file=supabase/migrations/20261129130000_paystack_api_wrappers_and_order_gate.sql
psql --no-password --set=ON_ERROR_STOP=1 --file=supabase/migrations/20261203150000_paystack_zero_customer_adjustment.sql
psql --no-password --set=ON_ERROR_STOP=1 --file=supabase/migrations/20261207170000_paystack_reservation_order_sync.sql
psql --no-password --set=ON_ERROR_STOP=1 --file=tests/postgres/card-financial-ledger.sql
psql --no-password --set=ON_ERROR_STOP=1 --file=tests/postgres/fee-recovery-concurrency-setup.sql
bash tests/postgres/run-concurrent-fee-recovery.sh
bash tests/postgres/run-concurrent-card-capture.sh
