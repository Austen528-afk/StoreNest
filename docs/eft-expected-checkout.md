# Expected EFT checkout · Step 2

Selecting EFT on the storefront authenticates the customer and calls
`public.open_expected_eft_checkout(p_groups jsonb, p_phone text, p_email text)`.
Each group supplies a business ID and catalogue item IDs, quantities, selections
and notes. The database uses the authenticated customer profile and the existing
order preparation trigger to validate products and compute each subtotal. One
transaction inserts the store orders, the expected payment and the order links.
The client displays the returned reference, expected ZAR amount, expiry and
verified destination after the RPC succeeds. The basket remains available for retry.

## Database changes

`supabase/migrations/20261210120000_expected_eft_checkout.sql` extends the order
method and fulfilment checks and the existing pricing trigger. EFT orders have
`payment_method=eft`, `status=awaiting_payment` and `payment_status=pending`.
The database freezes those orders and skips collection PIN issuance during this
step. Authenticated users can create EFT orders only through the checkout RPC.
Customer and owner views label the waiting state separately from order acceptance.

The migration adds three RLS-protected tables under `storenest_private`.

| Table | Purpose |
|---|---|
| `eft_receiving_destination` | One operator-verified active destination. Removing the row disables issuance and reopening. |
| `expected_eft_payments` | Customer, canonical basket, UUID, unique 16-character reference, positive amount in integer cents, ZAR currency, pending status, approved destination snapshot and validity window. |
| `eft_payment_orders` | Foreign keys link one expected payment to its store orders. Each order belongs to at most one payment. |

A transaction-scoped advisory lock serializes requests by customer. While a
reference is valid, the same customer's same basket resumes the saved price and
reference, even in another tab. Item and store ordering do not affect the lookup.
Changing basket contents creates a separately priced record. The previous
reference retains its original amount until expiry. After 24 hours reopening
creates a fresh record. Expiration does not imply payment or delete history.

## Isolated environment prerequisites

The proposal targets an isolated database with the StoreNest storefront, auth,
customer-profile and pricing baseline. The branch's storefront configuration
accepts only the existing isolated payment-preview project and its publishable key.
Paystack remains disabled on the EFT branch. No receiving account is seeded.
An operator must independently verify the destination and populate the private
singleton using privileged database access. Its bank name, holder, account number
and branch code must exactly match the existing active-account RPC. Optional
account type and instructions are shown only if the operator verifies and stores
them too. An absent RPC, missing row, mismatched destination or explicit inactive
flag prevents issuing instructions. Use synthetic details for isolated tests.

## Reproducing the checks

Run from the repository root.

- `node --test tests/*.test.cjs payments/*.test.cjs` runs the regression suite.
- `bash tests/postgres/run-eft-checkout.sh` runs on a fresh, disposable PostgreSQL 16 cluster with psql and PGDATABASE set. Its fixtures create synthetic roles, customers, stores, products and a receiving-account RPC. It exercises real SQL, two-store rollback, access controls and independent concurrent connections.
- `node tests/browser-eft-checkout.cjs` runs with Playwright and Chromium installed. Set CHROMIUM_PATH for a custom browser executable. The real storefront handlers run with a synthetic customer and controlled RPC responses through reload and retry.

This step records an expectation only. A reference provides no evidence that
money has arrived. Bank transaction ingestion and reconciliation remain pending.
