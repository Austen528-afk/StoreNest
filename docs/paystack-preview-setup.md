# Paystack test integration — Preview setup

This checklist applies only to the `feat/paystack-card-payments` Vercel Preview deployment. The server refuses production, the production Supabase project, and other branches. Do not add live credentials.

## Current setup gate

The endpoints are staged in the feature branch, but the Preview cannot safely connect yet: the connected Supabase project has only its production branch, and no persistent isolated payment database has been configured. The database connection variables below must point to a separate disposable or non-production Supabase project. GitHub Actions' ephemeral PostgreSQL service is for CI only and is not reachable by Vercel Preview functions.

Paystack preauthorization enablement and the customer pricing arrangement are also unresolved. Keep the integration disabled until those decisions and the isolated database are in place.

## Vercel Preview variables

Set these under the StoreNest Vercel project's **Settings → Environment Variables**, with **Preview** as the target and `feat/paystack-card-payments` as the branch filter. Store secrets as encrypted Vercel variables. Never add them to source files, expose them through `NEXT_PUBLIC_` names, or send them in chat.

| Variable | Value or source | Gate |
| --- | --- | --- |
| `STORENEST_PAYMENT_SUPABASE_URL` | HTTPS URL for the isolated payment test project, such as `https://<test-project-ref>.supabase.co` | Required before Preview endpoints can access a database. Must not use production project `cypbjzbagezdelmemuhb`. |
| `STORENEST_PAYMENT_SUPABASE_PUBLISHABLE_KEY` | Publishable/anon key for that isolated project | Used only to validate a user's Supabase access token. |
| `STORENEST_PAYMENT_SUPABASE_SERVICE_ROLE_KEY` | Secret (`sb_secret_…`) or legacy service-role key for that isolated project | Server-only. Grants the narrow payment RPC boundary; never use it in browser code. The adapter sends new `sb_secret_` keys only in `apikey`; legacy JWT keys also use `Authorization`. |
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

1. Establish an isolated database and apply the staged migration there only after its PostgreSQL CI run passes.
2. Push the reviewed feature commit and confirm that the Preview is built from that commit.
3. Add only the isolated database variables and test-mode Paystack credentials in the branch-scoped Preview environment.
4. Obtain Paystack's written preauthorization approval and confirm actual South African account costs and split/capture settlement behavior.
5. Resolve customer pricing and reconcile the database pricing-policy record before enabling initialization.
6. Register the exact Preview callback/webhook URLs, add the test webhook signing secret, then run test transactions only after those gates are cleared.

No production database, live credential, production endpoint, or automatic historical fee operation is part of this setup.
