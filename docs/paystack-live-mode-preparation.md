# StoreNest Paystack — Live Mode preparation (Step 1)

This branch adds a **read-only validation helper** for a future dedicated production payment configuration. It is not a live payment implementation or activation. Do not enter production credentials until the full live runtime, webhook verification and approved operational rollout are ready.

## Current safety state
- The production `PAYSTACK_PAYMENT_MODE` gate stays **disabled**, including for `live`.
- No live Paystack API client, capture path, database write path or customer-facing payment option is enabled by this branch.
- Existing DEMO S Test Mode and all prior customer, ordering, booking and Ozow behavior remain unchanged.
- No financial migrations are applied. No production database or Vercel environment variables change.

## Required before Live Mode rollout
1. Confirm Paystack live preauthorization entitlement, correct merchant account and DINOS subaccount.
2. Approve financial policies, verify a restorable production backup and rehearse the six financial migrations on a production-shaped isolated Supabase environment.
3. Implement a separate production repository/client and authorization boundary, with explicit allowlisting for a designated DINOS test business, staff controls and an emergency off switch.
4. Verify webhooks against **raw request bytes**, preferring the newer timestamped `Paystack-Signature` format with a dedicated server-only `PAYSTACK_LIVE_WEBHOOK_SECRET` (`whsec_`); accept legacy `x-paystack-signature` HMAC-SHA512 with the live API key only when the newer header is absent. Reject stale, malformed, and mismatched signatures. Do not dispatch or write records on signature verification alone. See https://paystack.com/docs/payments/webhooks/.
5. Verify idempotent reserve, PIN verification, capture, reconciliation and release paths, including failures and duplicate webhooks, before enabling money movement.
6. Start with one explicitly approved, controlled real transaction, preserve the evidence and reconcile fully before the next test.

The helper `server/paystack/live-configuration.cjs` returns only nonsecret metadata. Even if it validates, it does **not** authorize a payment, and the existing server gate remains closed.
