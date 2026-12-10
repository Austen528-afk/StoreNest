#!/usr/bin/env bash
# PGDATABASE must name an empty disposable database on an isolated test cluster.
set -euo pipefail
psql -X -v ON_ERROR_STOP=1 -f tests/postgres/eft-checkout-fixture.sql
psql -X -v ON_ERROR_STOP=1 -f tests/postgres/eft-checkout-assertions.sql
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
checkout() {
  PGOPTIONS="-c request.jwt.claim.sub=00000000-0000-4000-8000-$(printf '%012d' "$1")" \
    psql -XqtA -v ON_ERROR_STOP=1 -c "set role authenticated;
      select test_checkout(jsonb_build_array(test_group('aaaaaaaa-0000-4000-8000-000000000001',2)))->>'reference'"
}
pids=()
for i in {1..10}; do
  checkout 2 >"$out/retry-$i" & pids+=("$!")
  checkout "$((i+2))" >"$out/customer-$i" & pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
test "$(sort -u "$out"/retry-* | wc -l)" -eq 1
test "$(sort -u "$out"/customer-* "$out"/retry-* | wc -l)" -eq 11
psql -X -v ON_ERROR_STOP=1 -c "do \$\$ begin
  assert (select count(*)=11 from storenest_private.expected_eft_payments where amount_cents=7000);
  assert (select count(*)=11 from public.storefront_orders where payment_method='eft' and subtotal=70);
  assert (select count(*)=14 from storenest_private.eft_payment_orders);
end \$\$;"
echo 'EFT checkout and concurrent transactions passed.'
