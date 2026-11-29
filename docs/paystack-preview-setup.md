# Paystack test integration — Preview setup

This checklist applies only to the `feat/paystack-card-payments` Vercel Preview deployment. The server refuses production, the production Supabase project, and other branches. Do not add live credentials.

## Current setup gate

The separate Free Plan Supabase project `storenest-payment-test` (`dkslrhxristaoenngegx`) is the only database allowed for this feature Preview. Its branch-scoped Vercel Preview variables currently include the project URL and publishable key. The authorized ledger and payment API wrapper migrations are applied there; the project contains no seeded test users, products, orders, or financial records yet.

The server-only database service key is not configured, so payment API calls fail closed. The existing checkout price function is present in the hosted test schema, but no insert trigger invokes it; the new additive trigger migration must pass synthetic PostgreSQL tests and receive explicit approval before it is applied to the hosted test project. The existing Pay on Collection confirmation correction is also required for hosted cash-confirmation testing and remains unapplied pending authorization.

Paystack preauthorization eligibility and customer pricing remain unresolved. The Preview is protected by Vercel deployment protection; do not register external callback or webhook URLs until its isolation, endpoint security, and external-access method are confirmed. GitHub Actions' ephemeral PostgreSQL service is CI-only and is not reachable by Vercel Preview functions.

## Vercel Preview variables

Set these under the StoreNest Vercel project's **Settings → Environment Variables**, with **Preview** as the target and `feat/paystack-card-payments` as the branch filter. Store secrets as encrypted Vercel variables. Never add them to source files, expose them through `NEXT_PUBLIC_` names, or send them in chat.

| Variable | Value or source | Gate |
| --- | --- | --- |
| `STORENEST_PAYMENT_SUPABASE_URL` | `https://dkslrhxristaoenngegx.supabase.co` | Already configured for Preview on `feat/paystack-card-payments`; the server rejects any other project. |
| `STORENEST_PAYMENT_SUPABASE_PUBLISHABLE_KEY` | Publishable key for `storenest-payment-test` | Already configured for Preview on `feat/paystack-card-payments`; used to validate a user's Supabase access token. |
| `STORENEST_PAYMENT_SUPABASE_SERVICE_ROLE_KEY` | Secret (`sb_secret_…`) or legacy service-role key for that isolated project | Not configured. Add only as an encrypted, branch-filtered Preview variable after the hosted schema, RLS, and endpoint checks are ready. Server-only; never use it in browser code or chat. The adapter sends new `sb_secret_` keys only in `apikey`; legacy JWT keys also use `Authorization`. |
| `PAYSTACK_TEST_MODE` | `true` | Required. |
| `PAYSTACK_SECRET_KEY` | Paystack **Test Secret Key** beginning `sk_test_` | Encrypted server-side variable only. A live key is rejected. |
| `PAYSTACK_TEST_WEBHOOK_SECRET` | Paystack test-mode webhook signing secret beginning `whsec_` | Configure after a test webhook signing secret exists in the Paystack dashboard. |
| `PAYSTACK_PREAUTHORIZATION_APPROVAL_REFERENCE` | Paystack's written test-mode preauthorization approval/reference | Leave unset until Paystack confirms that preauthorization is enabled for the South African merchant account. |
| `PAYSTACK_PRICING_POLICY_STATUS` | `confirmed` | Do not set until provider charges and a permissible customer pricing arrangement are confirmed. |
| `PAYSTACK_PRICING_POLICY_REFERENCE` | The approved pricing decision reference | Must match the database pricing policy. Leave unset while unresolved. |
| `PAYSTACK_PREAUTH_FEE_BEARER` | `account` | Only after the pricing arrangement is approved; this keeps provider costs separate from the business's 5% StoreNest commission. |
| `PAYSTACK_RECONCILIATION_ENABLED` | `true` only when intentionally enabling test reconciliation | Defaults off. |
| `PAYSTACK_RECONCILIATION_TOKEN` | Random secret of at least 32 characters | Required only if reconciliation is enabled. Send it only as a server-to-server bearer token. |
| `PAYSTACK_RESOLUTION_OPERATIONS_ENABLED` | `true` only after cancellation/release operations are approved | Leave unset or `false` while the separate cancellation policy is under discussion. |

The current redirect-checkout implementation does **not** need a Paystack public key in browser code. It initializes checkout on the server and returns Paystack's hosted checkout URL. Do not add the Test Public Key as a frontend variable for this flow.

## Callback and webhook URLs

Vercel supplies `VERCEL_BRANCH_URL` to the Preview function. The callback URL is constructed server-side; there is no `PAYSTACK_CALLBACK_URL` environment variable.

After the feature commit is pushed, its Preview deployment is ready, and the isolated database is connected, use the deployment's exact branch URL:

- **Test callback:** `https://<VERCEL_BRANCH_URL>/api/paystack/callback`
- **Test webhook:** `https://<VERCEL_BRANCH_URL>/api/paystack/webhook`

Register the webhook URL in the Paystack dashboard's Test Mode configuration and place the matching `whsec_` test signing secret in `PAYSTACK_TEST_WEBHOOK_SECRET`. The webhook endpoint verifies Paystack's signature over the original raw body. The callback only asks Paystack to verify the reference; only the signed webhook and database ledger can advance payment state.

## Server endpoints

| Endpoint | Operation | Authorization |
| --- | --- | --- |
| `POST /api/paystack/initialize` | Server-validates one business order, amounts, fee reservations, and verified subaccount before creating a release-on-expiry preauthorization request. | Authenticated customer; exact same-origin JSON request. |
| `GET /api/paystack/callback` | Verifies the reference with Paystack and returns a non-authoritative status. | Hosted redirect; browser status is not payment evidence. |
| `POST /api/paystack/webhook` | Validates raw-body HMAC signature, amount, currency, reference, event order, and duplicate evidence. | Paystack signature. |
| `POST /api/paystack/capture` | Makes a capture request only after the atomic database operation confirms completed exchange and consumed collection PIN. | Authenticated business owner; PIN is not accepted from the browser. |
| `POST /api/paystack/release` | Releases a reserved authorization for a cancelled order. | Authenticated business owner and a disabled-by-default operations gate. |
| `GET /api/paystack/status?orderId=…` | Returns the actor's minimal ledger state. | Authenticated customer or business owner. |
| `POST /api/paystack/reconcile` | Verifies Paystack's captured transaction and both account-specific successful settlements before the database can recognize collection. | Disabled-by-default; server-to-server bearer token. |

Each business order gets its own authorization and settlement reconciliation. A multi-business basket is not initialized as one shared payment.

## Activation order

1. Run the separate synthetic PostgreSQL checkout validation and existing payment/concurrency suites.
2. Apply only explicitly approved migrations to `dkslrhxristaoenngegx`; do not use the production Supabase project.
3. Seed synthetic users, businesses, products, orders, and fee records; test the browser against Preview only after its server-only database key is branch-scoped.
4. Obtain Paystack's written preauthorization approval and confirm actual South African account costs and a permissible customer pricing arrangement.
5. Resolve customer pricing and reconcile the database pricing-policy record before enabling payment initialization.
6. Confirm a secure callback/webhook access method without changing project-wide Preview protection, then add the test webhook signing secret and perform test-mode transactions only after the activation gates are cleared.

No production database, live credential, production endpoint, or automatic historical fee operation is part of this setup.
