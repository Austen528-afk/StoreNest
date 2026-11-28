#!/usr/bin/env bash
set -euo pipefail

psql --no-password --set=ON_ERROR_STOP=1 \
  --command="BEGIN; SELECT pg_catalog.pg_sleep(0.25); SELECT * FROM private.create_card_payment_attempt('00000000-0000-0000-0000-000000000412', 'sn-concurrent-card-0412', 564, 'synthetic-test-pricing-policy'); COMMIT;" \
  >/tmp/storenest-card-concurrency-a.log 2>&1 &
pid_a=$!
psql --no-password --set=ON_ERROR_STOP=1 \
  --command="BEGIN; SELECT pg_catalog.pg_sleep(0.25); SELECT * FROM private.create_card_payment_attempt('00000000-0000-0000-0000-000000000413', 'sn-concurrent-card-0413', 564, 'synthetic-test-pricing-policy'); COMMIT;" \
  >/tmp/storenest-card-concurrency-b.log 2>&1 &
pid_b=$!
wait "$pid_a"
wait "$pid_b"

psql --no-password --set=ON_ERROR_STOP=1 <<'SQL'
DO $assert$
DECLARE
  v_reserved bigint;
  v_count integer;
BEGIN
  SELECT COALESCE(sum(reservation.amount_cents), 0)::bigint, count(*)::integer
    INTO v_reserved, v_count
  FROM private.fee_recovery_reservations AS reservation
  JOIN private.platform_fee_obligations AS fee
    ON fee.id = reservation.platform_fee_obligation_id
  WHERE fee.source_order_id = '00000000-0000-0000-0000-000000000411'
    AND reservation.reservation_state = 'reserved';
  IF v_reserved <> 500 OR v_count <> 1 THEN
    RAISE EXCEPTION 'Concurrent attempts reserved % cents across % rows; expected exactly one R5 reservation.', v_reserved, v_count;
  END IF;
END;
$assert$;
SELECT 'concurrent_fee_recovery_passed' AS result;
SQL
