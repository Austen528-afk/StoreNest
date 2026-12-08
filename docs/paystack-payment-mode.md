# StoreNest — Paystack Payment Mode (integration preparation)

## Server-side switch

`PAYSTACK_PAYMENT_MODE` is a server-only environment variable with exactly three recognized values:

| Value | Behavior |
|---|---|
| unset or `disabled` | **Default.** All Paystack payment API operations return `503 paystack_payments_disabled`. The existing `GET /api/storefront-config` remains available for StoreNest authentication and storefront data. |
| `test` | Permits payment operations **only** in the existing branch-restricted Vercel Preview running against DEMO S, with `PAYSTACK_TEST_MODE=true`, an `sk_test_` credential, valid isolated DEMO S credentials, and the existing preauthorization approval reference. |
| `live` | **Reserved and non-operational.** All Paystack API operations return `503 paystack_payments_disabled`, even if live credentials are accidentally configured. No live provider/repository implementation is selected. |

Invalid values also fail closed to `disabled`. Setting the switch in a browser, query string, or request body has no effect.

## Existing Test Mode path (Preview only)

The existing `PAYSTACK_SECRET_KEY`, `PAYSTACK_TEST_MODE`, `PAYSTACK_PREAUTHORIZATION_APPROVAL_REFERENCE`, `STORENEST_PAYMENT_SUPABASE_URL`, `STORENEST_PAYMENT_SUPABASE_PUBLISHABLE_KEY` and `STORENEST_PAYMENT_SUPABASE_SERVICE_ROLE_KEY` remain server-scoped to the isolated payment Preview. The URL is pinned in code to `https://dkslrhxristaoenngegx.supabase.co`. Existing pricing policy, PIN verification, card capture, settlement and 5% commission code remain unchanged. For example, R100 customer total allocates R95 to business and R5 to StoreNest before provider fees.

Test Mode is **not** a way to charge cards against production orders, even for demo businesses. The isolated Preview does not share production orders, customers or financial ledgers.

## Reserved Live Mode path (not enabled)

Future Live Mode must use a separately authorized and reviewed server-only credential set, distinct from the Preview Test Mode variables. Proposed separate configuration names **for a future implementation only** are `PAYSTACK_LIVE_SECRET_KEY` and `STORENEST_LIVE_PAYMENT_SUPABASE_SERVICE_ROLE_KEY`. Neither variable is read by this implementation; no value should be entered now. No production payment database write path or live Paystack client exists in this branch.

Before any Live Mode implementation or activation: approve payment and settlement policy; verify production-safe financial migrations and access controls against a production-schema clone; confirm correct provider account/subaccount and callback configuration; verify webhook signatures; run controlled transactions under separate authorization; implement a reviewed Live Mode runtime and audited on/off controls. Do not reuse the DEMO S service-role key or its payment history.

## Release safeguards

Deploying code must not activate Paystack. Production remains `disabled` by default; even `PAYSTACK_PAYMENT_MODE=test` or `live` on Vercel Production is rejected by the server gate. The public storefront configuration endpoint remains available, and the non-Paystack StoreNest/Ozow workflows are left unchanged.

**Current integration status:** Code and security tests only; do not merge, deploy, apply migrations, or process payments in this step.
