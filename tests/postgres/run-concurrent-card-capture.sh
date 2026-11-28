#!/usr/bin/env bash
set -euo pipefail

capture_a_log=/tmp/storenest-card-capture-a.log
capture_b_log=/tmp/storenest-card-capture-b.log
rm -f "$capture_a_log" "$capture_b_log"

psql --no-password --set=ON_ERROR_STOP=1 --tuples-only --no-align --quiet \
  --command="BEGIN" \
  --command="SELECT decision FROM private.claim_card_capture_after_collection('00000000-0000-0000-0000-000000000414')" \
  --command="SELECT pg_catalog.pg_sleep(0.75)" \
  --command="COMMIT" \
  >"$capture_a_log" 2>&1 &
pid_a=$!

for attempt in {1..100}; do
  if grep --quiet --fixed-strings 'claimed' "$capture_a_log"; then
    break
  fi
  if ! kill -0 "$pid_a" 2>/dev/null; then
    cat "$capture_a_log"
    wait "$pid_a"
  fi
  sleep 0.05
done
if ! grep --quiet --fixed-strings 'claimed' "$capture_a_log"; then
  cat "$capture_a_log"
  echo 'The first capture claim did not acquire the order lock.' >&2
  exit 1
fi

psql --no-password --set=ON_ERROR_STOP=1 --tuples-only --no-align --quiet \
  --command="BEGIN" \
  --command="SELECT decision FROM private.claim_card_capture_after_collection('00000000-0000-0000-0000-000000000414')" \
  --command="COMMIT" \
  >"$capture_b_log" 2>&1 &
pid_b=$!
wait "$pid_b"
wait "$pid_a"

if ! grep --quiet --fixed-strings 'duplicate' "$capture_b_log"; then
  cat "$capture_b_log"
  echo 'The concurrent second capture claim was not rejected as a duplicate.' >&2
  exit 1
fi

psql --no-password --set=ON_ERROR_STOP=1 <<'SQL'
DO $assert$
DECLARE
  v_capture_count integer;
  v_attempt_state text;
BEGIN
  SELECT count(*)::integer INTO v_capture_count
  FROM private.card_capture_attempts AS capture
  JOIN private.card_payment_attempts AS attempt ON attempt.id = capture.payment_attempt_id
  WHERE attempt.order_id = '00000000-0000-0000-0000-000000000414';
  SELECT attempt.payment_state INTO v_attempt_state
  FROM private.card_payment_attempts AS attempt
  WHERE attempt.order_id = '00000000-0000-0000-0000-000000000414';
  IF v_capture_count <> 1 OR v_attempt_state <> 'capture_requested' THEN
    RAISE EXCEPTION 'Concurrent capture claims created % capture rows and state %.', v_capture_count, v_attempt_state;
  END IF;
END;
$assert$;
SELECT 'concurrent_card_capture_claim_passed' AS result;
SQL
