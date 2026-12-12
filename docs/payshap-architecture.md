# StoreNest PayShap architecture

Phase 1 · Step 8 verified · 12 December 2026 · StoreNest synthetic provider. Production disabled.

A customer pays StoreNest directly from a banking app. Only evidence from an authorised source can establish receipt. StoreNest controls the ledger, balances and subsequent distribution. No live credentials, registration, bank contact, money movement or production changes in Phase 1.

## Baseline on main

Inspected source at `e26900d9daa6b9146dc662770196f54746d896cf`. This describes the repository, without asserting the state of deployed databases or provider accounts.

- [PR #216](https://github.com/Austen528-afk/StoreNest/pull/216) merged the selector and unavailable state. The tip of `feat/eft-payshap-checkout-ui` still equals its head `cb83bd2b6ee2f77a1861e2e293095c1f8757b5d8`. [PR #219](https://github.com/Austen528-afk/StoreNest/pull/219) merged a separate EFT panel with back navigation. Use that interaction pattern only.
- On main, `payment-selection.js` offers EFT, PayShap and Ozow online. PayShap calls `showUnavailable`. The browser selector smoke test asserts the unavailable message. No PayShap receiver, reference generation or confirmation is wired to that button.
- `storefront.html` gates submission to collection or the existing card path. It inserts one or multiple `storefront_orders` and can retrieve a collection PIN. Preserve customer details, bookings, cart and form state. An order, a payment and fulfilment have separate lifecycles. A browser return, PIN or completed order cannot prove receipt.
- The EFT view reads the HQ-selected account via `get_storenest_eft_receiving_account` and checks bank name and account number. This is a display interface. Provision a separate approved PayShap account identifier, ShapID and configuration version through restricted HQ controls. Verify ownership and freeze the destination per attempt. No EFT fallback.
- Vercel rewrites in `vercel.json` dispatch Paystack operations to `api/paystack.js`. Its router and handlers use method restrictions, customer ownership checks, server-side allocation checks, raw webhook signature verification and provider data validation. Preserve those routes and Ozow's separate configuration. Give PayShap its own server entry, secrets and release flags. Verify hosting function limits before deployment.
- Supabase provides authentication, PostgreSQL tables and RPCs. The existing private fee and commission tables use row-level security. Use narrow server operations and customer-scoped reads. Never expose privileged keys or raw credits in the browser.

## Integration evidence and decision

Reviewed public resources on 12 December 2026. Start with the receiving bank. If StoreNest can choose a bank, evaluate Standard Bank's merchant history first. For an existing FNB account test its credit feed first. Neither route needs an Android listener in the proposed design. No unrestricted PayShap network API, instant production credentials or guaranteed fit for this account was established.

A push payment starts with the customer choosing the registered destination. A ShapID routes funds to a linked account and identifies the recipient, not the order. A PayShap Request gives the payer an instruction to approve or decline. Request creation, acceptance and final credit are distinct observations. Require a bank-confirmed link between an incoming credit and the reference or original request.

| Route and official evidence | Publicly confirmed | Access and unresolved questions |
| --- | --- | --- |
| [Standard Bank Merchants Payshap](https://developer.standardbank.co.za/product/14443) and [developer onboarding](https://developer.standardbank.co.za/) | Authenticated merchant request creation by proxy or account, request details and history, merchant ShapIDs, QR and historical transactions. Basic Plan lists 100 calls per minute for listed operations. | Public specification. Test access by invitation, then app registration and product subscription. Merchant must be known to the bank. Confirm product sandbox entitlement, credential issuance, approval and costs. No verified PayShap-specific push contract or guarantee of final account credits in history. |
| [FNB catalogue](https://www.fnb.co.za/integration-channel/catalogue/serviceCatalogue-ZA/), [terms](https://www.fnb.co.za/downloads/promotions/2023/FNB_PayShap_TermsAndConditions.pdf) and [CSV guide, p. 3](https://www.online.fnb.co.za/rhelp_0_15/OBE_SA_Downloads/Downloads/PayShap/PayShap_Payments_CSV_Import_Guide_SA.pdf#page=3) | API and host-to-host account notifications, transaction history and statements. Register a ShapID or Shap Name to receive by proxy. The CSV channel specifies a 20-character alphanumeric recipient reference. | Verify PayShap coverage, rail identification, event authentication, retry rules, reference preservation, latency and account entitlement. The CSV constraint is channel-specific. An outgoing proof-of-payment message cannot authenticate an incoming credit. |
| [Capitec PayShap](https://www.capitecbank.co.za/personal/transact/payshap/), [Request](https://www.capitecbank.co.za/personal/transact/payshap-request/) and [fees FAQ](https://www.capitecbank.co.za/were-here-to-help/faqs/) | App transfers, proxy registration, requests and app alerts. FAQ lists free request sending and payer bands of free through R100, R1 above R100 through R1,000 and R3.50 above R1,000 through R3,000. Separate personal request limits apply. | These are consumer terms. No applicable business API rate, self-issued inbound credentials or authenticated merchant callback verified. Never ingest phone alerts. |
| [Nedbank Request FAQ](https://personal.nedbank.co.za/bank/digital-banking/needs/payments/payshap/payshap-request-faqs.html) and [Stitch merchant offer](https://stitch.money/payment-methods/payshap-request) | Nedbank explains request handling and expiry. Stitch advertises merchant requests and real-time confirmation. | Verify whether the merchant route credits StoreNest's own account directly, permits marketplace collections and provides authoritative transaction retrieval. Exclude pooled or intermediary settlement unless the requirement changes. |

For all candidates, public browsing is self-service. No complete online merchant onboarding path with guaranteed sandbox, keys, pricing and production approval was verified. Record per-credit, request, failed-request, monthly minimum and subscription costs as unknown until quoted or formally published. Confirm business registration and verification documents, permitted account type, merchant agreement, technical certification and any required consultation before selection. No application or contact in this phase.

### Regulatory gate

[SARB registration guidance](https://www.resbank.co.za/en/home/what-we-do/payments-and-settlements/regulation) requires registration through a sponsoring bank for qualifying third-party payment provider activities. Receiving customer money for onward payment to sellers could fall within that framework. Determine contractual seller, beneficial ownership and actual payment instructions with qualified South African advisers. Establish whether TPPP registration and system operator requirements apply. Obtain evidence of required approvals and written bank permission for collection and onward distribution. Resolve safeguarding and segregation, reconciliation, identity and AML obligations, POPIA data access and retention, tax, refunds, disputes and settlement timing. Keep production blocked pending review. An API subscription alone cannot resolve these questions.

## Independent design

**Funds**

Customer banking app → PayShap → approved StoreNest bank account. No split or payout instruction goes to PayShap.

**Evidence**

Authorised provider → dedicated receiver or authenticated history reader → private inbox → verification → exact matching → StoreNest order and accounting interface → internal distribution and reconciliation. No dependency on Capitec Bridge, Android, SMS, EFT detection, Ozow or card processing.

### Checkout and expected payments

1. Gate the new screen to test fixtures. Show amount, test destination, reference, expiry and pending status. Back restores the checkout. Cancel invalidates the attempt server-side. Never offer a customer action that verifies payment.
2. Authenticate the order owner and recompute totals from trusted prices. Lock the order and snapshot its version, merchant, method, amount in integer ZAR cents and approved destination. Start with one order per attempt. Block multi-store PayShap until an atomic group allocation policy exists.
3. Generate an opaque random uppercase alphanumeric reference with a database uniqueness constraint and collision retry. Bind length and alphabet to verified channel support. Never recycle expired references. A request ID is eligible only when bound server-side to this attempt. If a provider cannot preserve a reliable key, disable automatic matching.
4. Read status through an owner-scoped projection. Expiry or switching methods closes the old attempt. Late credits require review even if the customer opens another attempt.

### Adapter and receiver

Proposed internal operations only. No bank URL or signature scheme is assumed.

| Operation | Contract |
| --- | --- |
| capabilities | Report supported rails, account binding, reference rules, final statuses, retrieval, push, request and rate limits. Default to unsupported. |
| createRequest / readRequest | Optional merchant flow. Persist idempotency key and provider request ID. Fetch state after uncertain creation before retrying. |
| authenticateDelivery / normalize | Verify original bytes and authenticated metadata under the configured provider contract. Map only recognised fields and preserve an evidence digest. |
| readCredit / listCredits | Retrieve authoritative status by transaction ID or page through account history using a durable cursor and overlap window. |
| reconcile | Compare posted credits and statements by account, transaction, currency, amount, date and totals. Surface omissions, duplicates and reversals. |

Canonical event fields include environment, provider, receiving account token, rail, direction, delivery ID, transaction ID, optional request ID, raw recipient reference, amount in cents, currency, source status, booking time, received time, evidence hash and verification provenance. Derive trust and environment from server configuration. Unknown finality or missing identity blocks automation.

- Restrict method, body size and schema. Use TLS and the provider's documented authentication, pinned issuer and audience where applicable, key rotation, freshness checks and persistent replay IDs. Reject forged events. Treat unverified notifications only as unusable evidence. Use authenticated retrieval if push cannot establish finality.
- Commit the inbox record before success acknowledgement. A repeated authentic delivery with identical digest gets the previous acknowledgement. Quarantine conflicting reuse of an ID. Retry transient failures with bounded backoff and alert on dead letters. Persist page checkpoints only after durable ingestion. Poll within quotas when push is unavailable. Measure lag before promising real-time detection.
- Accept only a final incoming PayShap credit to the configured account, with exact ZAR cents, valid time window and exactly one active matching reference or trusted request binding. Both identifiers must agree if present. Reject name, amount-only, approximate and truncated matches. Hold ambiguous, late, partial, excess, wrong-method, mismatched and second genuine credits for reconciliation. Never discard received money because an order is closed.
- Lock credit, attempt and order in a consistent order. Recheck version, unpaid state and payment method. Atomically bind one credit, update payment state to matched and enqueue one accounting event. A competing method that already won prevents confirmation. Keep fulfilment blocked until posting succeeds. Retry using the original key. Reversals freeze affected balances and create reviewed compensating entries.

### Proposed PostgreSQL records

Private schema with RLS and explicit revocation of public, anonymous and customer writes. Grant distinct ingestion, matching, posting and audit roles only the operations required. Restrict function execution, pin search paths, audit administrative access and test cross-tenant denial. Keep raw evidence encrypted with limited retention and redact logs.

| Proposed record | Fields and invariant |
| --- | --- |
| payshap_destinations | Approved version, environment, provider and account token. Audit every change. |
| payshap_attempts | Order FK, owner, order version, reference, request binding, amount, currency, destination version, expiry and state. Unique reference and one open attempt per order. |
| payshap_events | Immutable authenticated deliveries, digest, source and timestamps. Unique environment, provider and delivery ID. |
| payshap_credits | Unique environment, provider, account and bank transaction ID. Link all status events. Prevent stale status downgrades. Use one active source per account to avoid duplicate feeds. |
| payshap_matches | Unique accepted credit and unique accepted attempt. Shared order-level payment claim across methods. Record decision and reason. |
| payshap_outbox | Unique payment and action key, retry count and delivery state. Accounting consumer enforces the same key. |
| payshap_reconciliation | Per-account cursor, statement controls, exceptions and signed-off resolutions. Preserve evidence and actor history. |

An attempt moves from pending to matched on verified credit. A future final paid transition requires separate StoreNest authority after accounting acknowledgement. The test acknowledgement never releases an order. Cancelled, expired or failed attempts cannot reopen automatically. Credits progress from observed to verified, applied and reconciled, with a separate review or reversal path. Unknown or out-of-order events cannot independently advance an order.

## StoreNest accounting and distribution

- `payments/paystack-exchange-release.cjs` calculates a 500 basis point current fee with half-up rounding, then caps historical recovery at the remaining subtotal. Business settlement is the residual. Platform allocation combines the current fee and recovered debt. `server/paystack/repository.cjs` uses payment attempt and settlement RPCs. These represent card-specific evidence and lifecycle stages.
- `supabase/migrations/20261114200227_publisher_commission_test1.sql` defines private platform fee obligations, publisher commissions and recovery checks. The collection routine calculates 5% of order value and 15% of that fee for an eligible publisher. It guards earning against fee recovery. `publisher.js` reads summary and record RPCs. The collection routine and existing method constraints cannot simply accept PayShap.
- `payments-dashboard.js` derives sales from order history and explicitly identifies missing payout ledger connectivity. Never derive available funds from completed order totals. A universal posting and payout interface was not verified on main.

Step 7 hands verified receipts to StoreNest. StoreNest owns all subsequent allocation, revenue recognition, reconciliation and payout decisions. No provider-specific distribution policy is required to test this boundary.

StoreNest owns internal balances and payout management. Separate payout permission from posting. Require reconciled available balance, verified beneficiaries, dual approval, unique payout instructions, audit and a hold on exceptions. Phase 1 uses a recording stub with no bank transport.

## Simulation and activation

Use a dedicated test database, synthetic orders and identities, separate issuer and keys, isolated queues, mock clock and no bank egress. Production must have no simulator route or trust in test credentials. Exercise authentic synthetic credits, forged payloads, duplicates, racing workers, delayed arrivals, cancellations, wrong accounts, request approval without credit, failed posting retries, reversal and statement gaps. Assert exactly one balanced posting for a valid credit and zero real transfers. Test existing methods on their respective branches without merging them.

Default server flags for checkout, ingestion, matching, posting and payouts to off. Production deny takes precedence over UI settings and all test overrides. Require distinct approval for every live capability after Phase 1. Before any activation, verify account ownership, direct settlement, merchant and regulatory clearance, reference fidelity, finality mapping, API authentication, sandbox results, monitoring, reconciliation, audit retention, incident handling and rollback. On uncertainty stop confirmation and payouts, preserve evidence and reconcile before resuming. Phase 2 covers access and integration. Phase 3 requires separately authorised live verification.

## Step 2 verification

The existing selector opens a native modal only on the synthetic checkout form at the intercepted HTTP loopback path `/__tests__/payshap-checkout.html` on 127.0.0.1. No deployed page or production switch was added. The fixture reads the displayed summary and checks that both total labels agree. These labels are suitable only for a demo. Step 3 must compute amounts on the server.

The modal contains plain text, non-payable placeholders and a fixed pending state. Back, Cancel and Escape remove it and return focus. Cancellation also displays a local notice. No request, persistent attempt, paid transition, accounting operation or bank capability exists in this preview. The origin check limits presentation only. It cannot authorise a payment.

Run with Playwright and Chromium installed from the project root.

- `node tests/browser-payment-selector-smoke.cjs` checks the existing unavailable state and selector behaviour.
- `node tests/browser-payshap-checkout.cjs` intercepts all traffic and exercises the storefront markup, summary renderer, real selector and payment navigation. Set `PAYSHAP_SHOTS` to an existing output directory for screenshots. Use `PAYSHAP_PREVIEW=1` on a graphical workstation to pause on the interactive mobile preview and resume after inspection.

Passed locally in Chromium at 1440 × 1024, 390 × 844 and 320 × 700 with product and booking fixtures. Tests cover pending state, changed totals, cancellation, preserved fields, method switches, layout, console errors and blocked origins. The booking slot and fulfilment fields are synthetic. EFT uses a stub RPC and Paystack submission is intercepted. This does not verify live integrations, complete order submission, the full appointment application or physical devices.

## Step 3 verification

The database-backed preview adds test-only creation, owner status and cancellation. It uses the same selector as Step 2. The standalone visual smoke test retains its fixed placeholder. Production still has no PayShap endpoint, customer activation setting or credentials.

### Test isolation and schema compatibility

The versioned SQL file is `tests/payshap/migrations/20261212000100_expected_payments.sql`. Keep it outside the Supabase migration path. The runner creates a fresh SCRAM-protected cluster on an ephemeral 127.0.0.1 port with random passwords and deletes it after the suite. The migration requires the synthetic database name, loopback listener and fixture marker. No remote database URL is accepted.

The runner loads the existing storefront financial baseline and the business_items table from the checkout baseline. Only the disposable copy expands the order payment-method constraint to include payshap. The test-only order and catalogue triggers would require separate review before any live deployment. Full deployed schema parity, provider terms, Supabase JWT integration and production deployment remain unverified.

| Private table in payshap_test | Rule |
| --- | --- |
| destinations | One approved synthetic token. Revoke and insert a new version to change configuration. |
| attempts | UUID, shared synthetic order and owner FKs, microsecond order version, unique reference, positive bigint cents, ZAR, test, payshap, versioned destination FK, immutable creation and expiry, status, update and cancellation times. A partial unique index limits pending attempts to one per order. |
| creation_keys | Every successful request UUID maps to its attempt, including concurrent calls sharing an attempt. Late retries cannot replace a terminal payment or renew its window. |
| history | Trigger records the initial state and terminal transition, time and customer identity when available. Application roles cannot write history. |

The restricted server adapter resolves an opaque fixture session to a customer and sets a transaction-local identity. The browser has no database login. RLS denies direct access with explicit revocations. A dedicated backend role executes only owner-bound create, read and cancel operations through fixed-path definer functions. The operator role can sweep due attempts. Only the fixture administrator provisions synthetic orders and destinations.

### Amounts, references and lifecycle

The server locks one new unpaid PayShap order, checks owner and order version, and locks available product prices for that business. Only simple product lines are supported. It rejects cross-store items, unpriced options, invalid quantities, stale subtotals and fractional cents. It multiplies integer cents by quantity. Catalogue, order or destination changes invalidate affected pending attempts without rewriting historical snapshots.

PostgreSQL pgcrypto provides random bytes. Uppercase hex uses 16 characters by default, configurable from 14 to 20. Only a reference conflict retries, up to eight draws. Cancelled and expired references stay reserved. These are simulation choices. Verify entropy, accepted characters, length, case, truncation and statement preservation with the receiving provider. A ShapID identifies a destination only.

The default test window is 900 seconds, configurable from one second to one hour. The server controls time. Creation, status and cancellation enforce expiry. The operator sweep can expire idle attempts. No production scheduler exists. Back retains a pending reference. Cancel, Escape and switching methods close it. Terminal states are cancelled, expired or failed. A fresh request is required for a new attempt. Late credits must go to future reconciliation. No paid, matched, accounting or payout operations exist here.

### Reproduce the checks

Run as a non-root user with Node, pg, Playwright with Chromium, and PostgreSQL including pgcrypto. Put initdb and pg_ctl on PATH or set PG_BIN to their directory. The verification run used PostgreSQL 19.0 from the embedded Linux package 19.0.0-beta.20 and pg 8.23.1.

- `NODE_ENV=test node tests/payshap/expected.cjs` tests real constraints, transaction rollback, forced collision recovery, grants, ownership, versioning, state transitions, 24 simultaneous requests for one order and 64 independent creates.
- `NODE_ENV=test node tests/payshap/browser.cjs` exercises the same database-backed operations in Chromium at widths 1440, 390 and 320. Set PAYSHAP_PREVIEW=1 for an interactive mobile pause. The server binds a synthetic session and order. The test changes both browser total labels and checks that the server total wins.
- Run both Step 2 suites above. The database tests cover simple product orders. Bookings remain visual regression fixtures only.

## Step 4 · Independent transaction receiver

### Scope and entry point

The test harness starts a Node HTTP listener on an ephemeral 127.0.0.1 port. Only `POST /api/payshap/transactions` with the exact loopback host and port is routed. No Vercel rewrite, public handler or customer endpoint is installed. Startup requires the explicit test environment, NODE_ENV=test, no Vercel runtime, the disposable database and dedicated ingestion login, a local listener and fsync enabled. The test server never initiates a bank connection.

The receiver accepts application/json with optional UTF-8 charset and no content encoding. Headers and body are each limited to 8192 bytes. The body deadline is three seconds. Header and request deadlines are four and five seconds. A database lock wait is limited to three seconds and a statement to five seconds. Responses disable caching and omit database and authentication details.

### Provisional StoreNest contract v1

These fields, signatures and responses belong to StoreNest's test fixture. No bank protocol is implied. The adapter authenticates the exact delivery before parsing it. The test wire body is already in the internal format. Future adapters must authenticate each provider's native bytes, preserve relevant evidence and explicitly map only verified semantics. Revisit authentication, TLS, destination mapping, finality, retry rules, retention and provider acknowledgements before any live integration.

| Source | Fields and rules |
| --- | --- |
| Required body | schemaVersion is integer 1. environment is test. provider is fixture-a or fixture-b and must match the issuer key binding. |
| Required identities | eventId, transactionId and destinationId are lowercase UUIDv4. destinationVersion is a positive signed 32-bit integer. New evidence requires the approved Step 3 test destination and version. |
| Required classification | type, direction and status must be an allowed combination below. Unknown values fail validation. |
| Required money | amountCents is an integer from 1 through 999999999999. currency is ZAR. Direction carries the sign. |
| Required times | occurredAt and providerAt use UTC ISO timestamps with milliseconds and Z, years 2000–2099. Occurrence precedes or equals provider time. Provider time may be up to 120 seconds ahead. Older evidence can arrive in a fresh signed envelope. |
| Optional body | reference is 1–32 uppercase ASCII alphanumeric characters if supplied. An omitted reference stays null. No other optional fields, free text, names, banking credentials or account numbers are accepted. |
| Required transport | One each of X-PS-Issuer, X-PS-Key, X-PS-Time, X-PS-Nonce and X-PS-Signature. The server establishes the trust binding. |
| Server generated | receiptId, receivedAt, exact evidence bytes, SHA-256 digest, provenance synthetic-ed25519-v1 and processing state received. Each delivery records its issuer, key ID, signing time, nonce, digest and outcome. |

Conditional rules depend on event type. Requests are outgoing and created or approved. Incoming credits may be notified, pending, failed or confirmed. Reversals are outgoing and reversed. Corrections may be incoming or outgoing and must be corrected. Even a confirmed status is a provider assertion awaiting later verification. Request approval, missing references and unmatched evidence never cause order updates.

Example synthetic body shown expanded for readability. Tests replace identifiers and times with fixture values. Encode with compact JSON.stringify in UTF-8. Reject duplicate keys, alternate numeric representations, invalid UTF-8 and unexpected fields.

```json
{
  "schemaVersion": 1,
  "eventId": "39db02c3-9006-47d3-a449-9bcfc7b0dd08",
  "environment": "test",
  "provider": "fixture-a",
  "transactionId": "655f59a5-f5fc-418d-8d9f-67a0a2a28387",
  "type": "credit",
  "direction": "incoming",
  "status": "pending",
  "reference": "DEMOEXAMPLE00001",
  "amountCents": 24950,
  "currency": "ZAR",
  "destinationId": "591dfcb4-7c27-4491-bcd1-5efe9b61cb02",
  "destinationVersion": 1,
  "occurredAt": "2026-12-12T12:00:00.000Z",
  "providerAt": "2026-12-12T12:00:01.000Z"
}
```

### Authentication, retries and durable acknowledgements

Disposable Ed25519 key pairs are generated in Node. Only active, issuer-scoped test public keys are trusted. Rotation allows overlapping key IDs and explicit revocation. No private key is committed, logged or delivered to a browser. The signed prefix consists of the following seven values in order, each terminated by one LF byte, followed by the exact body bytes.

1. StoreNest-PayShap-test-v1
2. POST
3. /api/payshap/transactions
4. Issuer
5. Key ID
6. Ten-digit Unix seconds within 120 seconds of receiver time
7. Fresh lowercase UUIDv4 nonce

The Ed25519 signature uses unpadded base64url. Node crypto verifies the signature. No comparison of secret strings is needed. The logical audience and route remain stable across ephemeral ports.

| Situation | Durable result and HTTP response |
| --- | --- |
| First valid delivery | Commit one inbox event and one delivery. HTTP 200 returns only receiptId and receivedAt, after synchronous commit. |
| Same event and exact bytes, fresh signed nonce | Record the retry and return the same receipt and original time. No duplicate inbox work. |
| Already recorded issuer and nonce | Reject with 409 and append a replay audit, including after a restart or key rotation. Re-sign retries with a new nonce. |
| Existing event ID with changed bytes | Reject with 409. Record the conflicting digest and audit. Preserve the original. Even reordered JSON requires a new event ID. |
| Same transaction, different event IDs | Retain each event independently, including corrections and reversals. |
| Validation or authentication failure | No trusted inbox write. HTTP 400, 401, 404, 405, 408, 413, 415 or 422 according to the failing check. |
| Database failure or uncertain acknowledgement | No success before commit. Roll back failed writes, return 503 when possible and retry the original body with a fresh signed nonce. A lost reply after commit resolves to the original receipt. |

### Persistence and evidence boundaries

`tests/payshap/migrations/20261212000200_transaction_receiver.sql` runs only after the Step 3 migration in the disposable fixture. Transaction-level advisory locks serialize nonce and event decisions in that order. Unique keys enforce issuer plus nonce and environment plus provider plus event ID. The transaction ID has a non-unique history index. Delivery and audit records link back by foreign keys. Original bytes remain private in the disposable cluster. The synthetic payload deliberately excludes personal banking details. Live encryption, retention and key custody require separate design verification.

- `payshap_test.inbox` holds immutable evidence and normalized values. No matching state is available.
- `payshap_test.deliveries` binds each recorded transport nonce and digest to the receipt.
- `payshap_test.security_log` records replay or conflict reason and delivery identity without copying the conflicting payload.

All three tables have RLS, restricted grants and triggers blocking updates, deletes and truncation. The dedicated ingest login executes a fixed-path function. Its non-login definer can inspect approved destinations and append only the permitted records. It has no order, payment attempt or financial posting rights. The HTTP receiver is the authentication boundary. Never distribute its database credential to a sender or customer.

### Receiver verification

Run `NODE_ENV=test node tests/payshap/receiver.cjs` with Step 3 prerequisites. The fixture creates a fresh cluster with random credentials. Tests use real local HTTP and PostgreSQL on 16.16 and 19.0. PostgreSQL 16 matches the repository integration workflow major version. The deployed Supabase version and schema were not queried.

Checks include 24 simultaneous fresh deliveries of one event, 64 independent events, simultaneous nonce replay, eight lifecycle events on one transaction, forced statement and deferred commit errors, interrupted response, server restart with the database retained, and destination rotation. The order stayed unpaid and the expected attempt stayed pending throughout receipt tests. A separate Step 3 destination rotation at the end invalidates pending attempts by design. The receiver has no authority to do so.

The Step 2 and Step 3 regressions passed, along with 38 offline Ozow and Paystack checks. No separate EFT or Android branch was merged or exercised end to end.

## Step 5 · StoreNest synthetic provider

The simulator sends synthetic evidence over actual HTTP to the Step 4 receiver. This is StoreNest's test contract. It does not represent an official bank simulator, bank limits or proof of settlement. Only the test harness creates orders, looks up the approved synthetic configuration, injects faults and verifies database results. The signing and delivery path never writes inbox rows directly. No matching, order confirmation, ledger, balance or payout functions are invoked.

### Run locally

Use a non-root account with Node, pg, Playwright, Chromium and PostgreSQL including pgcrypto. Set PG_BIN to a trusted local PostgreSQL bin directory if necessary. Use an isolated shell without payment credentials, database connection settings, deployment variables or PAYSHAP overrides. No database URL, receiver URL, supplied key, account, customer or arbitrary event is accepted.

```sh
NODE_ENV=test node tests/payshap/simulator.cjs all 600 > run.json
node tests/payshap/simulator-report.cjs < run.json > run.csv
NODE_ENV=test node --test tests/payshap/simulator.test.cjs
```

The exported async function `simulate({group:"lifecycle",delaySeconds:600})` in `tests/payshap/simulator.cjs` returns the same structured report. Groups are all, credits, lifecycle, mismatch and recovery. Default delay is 300 seconds. Select 1–86400 seconds of synthetic business time. Each run starts a new cluster and generates fresh identities and keys. Results are repeatable by outcome, with different IDs. The CSV converter accepts passing runs only.

### Evidence path

1. Seed single-business synthetic orders in the disposable financial and catalogue baselines. Six amount cases open the Chromium checkout through the existing button. Other cases use the same restricted expected payment operation directly.
2. Retrieve the owner-scoped pending snapshot and approved test destination. Construct v1 events using integer cents and UUIDv4 identifiers. Multiple updates share the same transaction ID and have separate event IDs.
3. Sign each delivery with an ephemeral Ed25519 key for fixture-a. The delayed case backdates business timestamps. Authentication always uses the current Unix second and a new nonce, except for the deliberate replay case. The expiry case waits only for a one-second test TTL. Configuration rotation happens before long-lived pending attempts are opened.
4. Send to the private receiver's own ephemeral 127.0.0.1 port through a direct HTTP agent. Do not follow redirects. After a discarded reply, connection interruption or 503, sign the identical bytes again after 25 ms and then 50 ms. Stop after three attempts. A permanent 4xx is final.
5. Verify persisted evidence bytes, counts, receipt identities and original times against PostgreSQL. Compare expected-payment status and order state before and after each case. Late and cancelled cases start after the intended transition. No incoming event changes those states. The cluster is removed after verification.

### Scenario catalogue and results

[Complete per-scenario report](payshap-simulator-run.csv) contains 130 passing rows on PostgreSQL 16.16 with a 600-second business delay. Each row gives expected and actual responses, identities, stored event and unique receipt counts, expected payment and order states, and relevant amounts and references. Multiple IDs and responses are separated by vertical bars. Inapplicable identifiers are blank. The 64 parallel independent orders and five mixed cases each have individual rows.

| Scenario group | Expected and observed behaviour |
| --- | --- |
| Checkout at R0.01, R10, R100, R249.50, R1,000 and R10,000 | 200 each. Six distinct orders, references, transaction IDs, events and receipts. |
| Delayed credit, pending, failure | 200 each. Store original provider status with fresh transport authentication. |
| Pending then confirmed or failed | 200 twice per scenario. Two events on one transaction. |
| Request created, request created then approved | 200 per event. Approval creates no credit. |
| Reversal, correction, out-of-order pending and confirmed | 200 per event. Preserve each distinct update. |
| After expiry or cancellation | 200. Preserve evidence and retain the existing terminal attempt state. |
| Under, over, one cent short or extra, two partial credits, two equal credits | 200 per valid credit. No aggregation or financial deduplication. |
| Missing, unknown, incorrect, other order or truncated reference | 200. Keep the supplied bytes and preserve absence. No reference repair or association. |
| Lowercase or whitespace in reference | 422. Outside the Step 4 uppercase grammar. |
| Unknown destination, revoked configuration, previous version | 422. No new evidence for obsolete or unknown destinations. |
| USD, outgoing credit, production environment | 422. No accepted record. |
| Wrong signature or production-scoped key | 401. No accepted record. |
| Two or five sequential copies, or 24 parallel copies with fresh nonces | 200 for each delivery. One event and one receipt per scenario. |
| Reused nonce or conflicting payload on one event ID | 200 then 409. Preserve original evidence. |
| Same transaction with different amounts on distinct event IDs | 200 twice. Both assertions remain available for later review. |
| Out-of-order duplicates | Four 200 responses, two events and two receipts. |
| Lost acknowledgement | Discard the committed response before parsing. Retry returns 200 with the original receipt. |
| Temporary receiver outage, restart and retry | Connection refused then 200 after recovery. A separate restart case returns the original receipt on both deliveries. |
| Temporary database failure | A test trigger aborts delivery persistence. 503 and zero partial events, then 200 after removing the fault. |
| Exhausted retry budget | Three refused connections, explicit exhaustion, no inbox row. |
| 64 independent concurrent events | 64 distinct orders, transactions, events and receipts. |
| Mixed parallel batch | Three 200 responses for confirmed, pending and failed evidence. Two 422 responses for unsupported currency and zero cents. |
| Production, deployment, database URL, database host, receiver override, external URL, supplied key, customer or account | Nine preflight rejections before starting a cluster or receiver. |
| Redirect | One empty loopback probe gets a 307. No second request and no signed event sent to the probe. |

The full run used 76 synthetic orders. PostgreSQL recorded 117 unique events, 117 original deliveries and 32 accepted retries. All orders stayed unpaid. No unexpected payment transitions, platform fee obligations or publisher commissions were observed. The simulation does not exercise a live ledger or payout provider. No branch integration with the independent EFT engine or Android bridge was attempted.

The simulator tests repeat the full catalogue and run a separate one-hour delayed lifecycle group. Step 4 receiver, Step 3 payment and connected checkout, Step 2 checkout and selector tests passed, as did 38 offline Ozow and Paystack tests. These results establish test reception only. Step 6 must independently verify finality and matching eligibility before any test order confirmation.

## Step 6 — Automatic detection and matching

Run `NODE_ENV=test node tests/payshap/matching.cjs` with the simulator prerequisites and PostgreSQL 16. The matching fixture explicitly enables commit timestamps, the isolated migration `tests/payshap/migrations/20261212000300_matching.sql` and the loopback detector in `server/payshap/detector-test.cjs`. The original simulator remains receiver-only. No production migration, provider authority or scheduled production process is configured.

### From receipt to verification

1. The signed HTTP receiver commits immutable evidence independently of the worker. Discovery reads committed receipts even if the network acknowledgement is lost. A unique job per receipt survives restarts. Configure 1–24 workers and a 5–5000 ms interval. The test uses 15 ms. Workers skip locked jobs. Three failed attempts with bounded delays lead to quarantine with diagnostics, allowing other jobs to proceed.
2. The worker serialises decisions by provider transaction, locks the order and related pricing, destination and attempt records, then checks their current state. Require an exact active reference, consistent ownership, eligible time, current unpaid order and version, exact integer ZAR cents, approved destination and configuration version. No fuzzy match or combination of partial amounts is allowed.
3. Only a confirmed incoming synthetic PayShap credit with an accepted delivery, approved test signing authority and intact evidence qualifies. Request approval, a signed notification alone and pending status cannot confirm receipt. A pending event may resolve to confirmation or failure. Contradictions, reversals and corrections preserve history and block downstream use.
4. The job, immutable decision, unique confirmation and transition to matched commit atomically. Uniqueness covers the provider transaction, attempt and order. A verified test order remains financially unpaid. The owner sees status through restricted polling every 250 ms with a slower retry on temporary errors. A reference selects the eligible order and does not prove payer identity. Without payer data, a different person paying the exact amount against a valid reference can fund the referenced order. Live reference preservation and payer policy require provider verification.
5. The private jobs, decisions and confirmations tables use row security and restricted functions. The detector can discover and process work. Reviewers use `review_queue()` for unresolved evidence and exceptions. Two competing genuine credits visible before matching are ambiguous. A later extra credit places the prior confirmation on hold. The read-only `ready_for_accounting()` interface withholds unresolved, conflicting or retired-destination matches. Step 7 must recheck eligibility atomically with accounting and enforce idempotency. No ledger, allocation, paid transition or payout occurs here.

### Verification on PostgreSQL 16.16

[Complete matching results](payshap-matching-results.json) cover 168 checks, 137 receipts, 137 decisions, 86 synthetic confirmations and 40 review entries including later holds. No orders were marked paid. The suite exercises 24 duplicate deliveries, 24 workers, 64 independent credits, separate customers with equal totals, competing updates, rollback, restart and exhausted retries. All six amounts from R0.01 through R10,000.00 are synthetic.

Seven local browser flows measured median / p95 / maximum in milliseconds using PostgreSQL commit times, job detection timestamps and browser DOM observation. The nearest-rank p95 equals the maximum for seven observations.

| Interval | Median | p95 | Maximum |
|---|---:|---:|---:|
| Inbox commit to detection | 3.48 | 14.56 | 14.56 |
| Detection to confirmation commit | 2.39 | 9.91 | 9.91 |
| Confirmation commit to checkout | 217.93 | 229.81 | 229.81 |
| Signed HTTP submission to checkout | 230.62 | 237.82 | 237.82 |

The 64-credit burst took 159.69 ms. No measurement includes bank delivery time. The original 130-scenario simulator, receiver, expected payments, selector, browser checkout and 38 offline Ozow and Paystack tests passed. Separate EFT detection and Android branch suites were outside this run.

## Step 7 — Verified receipt handoff to StoreNest

**Owner scope correction, 12 December 2026.** PayShap serves two objectives, direct customer payment into StoreNest’s designated account and automatic verification of incoming credits. Tasks 3–7 replace PayShap distribution work with a verified handoff to StoreNest. The original eight steps and 51 tasks are retained. All synthetic funds stay in suspense. The direct bank transfer and live verification remain external integration dependencies.

### Existing financial rules reviewed at b260897d

- [Current card ledger and collection rules](../supabase/migrations/20261128233000_card_financial_ledger_and_atomic_reconciliation.sql) and [earlier card and collection commission flow](../supabase/migrations/20261115160258_publisher_card_commission_flow.sql) use 5% of subtotal, then 15% of the rounded fee for the referred publisher. PostgreSQL numeric round to two decimal places rounds positive half cents up. These functions restrict the method. Collection creates outstanding obligations and pending commissions. Fee recovery gates earned status. Card settlement checks capture and completed exchange. It reads the business owner profile at settlement. The referral comes from businesses.owner_id → business_owner_profiles.referred_by_publisher_id → publisher_profiles.id. A referral alone does not establish an approved active-status test or attribution date for PayShap.
- [Card split calculation](../payments/paystack-exchange-release.cjs) uses 500 basis points, integer half-up rounding and caps historical fee recovery at the post-fee residual. The remaining portion goes to the business. Recoveries must be distinguished from current revenue. The reservation, capture, fee event and settlement operations are specific to card orders. Existing order dashboard summaries cannot establish payout eligibility. No method-neutral PayShap settlement, debt recovery, balance release or payout authority was verified.
- Do not invoke card capture or collection confirmation here. Those decisions remain with StoreNest outside this handoff. No live provider fee is assumed. The simulated provider cost is zero.

### Implementation and verification

Run `NODE_ENV=test node tests/payshap/accounting.cjs` with the Step 6 prerequisites. Only accountingFixture enables [the test migration](../tests/payshap/migrations/20261212000400_accounting.sql) in a disposable local cluster. It uses the existing order, merchant, owner profile, referral and Step 6 data. The separate receipt ledger avoids the card and collection constraints. No shared financial table is repurposed.

- contexts records the server-side business, owner, referral and publisher status at attempt creation to detect drift. This snapshot confers no earnings. A missing profile or changed association blocks posting. The isolated worker enumerates unbooked confirmations. Only ps_books can request a receipt through the restricted function. No amount, beneficiary or rate comes from a caller.
- book() serialises by provider transaction, locks the order, attempt, association and destination, then fences incoming evidence writes with short shared table locks and rechecks the Step 6 handoff at READ COMMITTED. These locks can delay ingestion and require load testing before any future production design. A committed reversal blocks new posting. An event waiting behind the fence is a subsequent exception. receipt_review() links immutable review evidence to the original posting for restricted investigation. No automatic reversal or refund is made. Future corrections require separate compensating entries.
- receipts records a unique original per provider transaction, order, attempt and confirmation under receipt-only-v1. journal records one bank debit and one unallocated liability credit in integer ZAR cents. A deferred constraint verifies both legs at commit. RLS, fixed function paths, restricted grants and append-only triggers protect the records. The returned ID acknowledges only the receipt. Retrying returns the same ID while eligible. Orders stay unpaid and attempts stay matched. No available balance or payout record exists.
- [Scenario report](payshap-accounting-results.json) includes 55 checks on PostgreSQL 16.16, eight amounts, four businesses, two active referral profiles, one inactive and one absent referral, two customers, 24 duplicate calls, 24 worker connections and 64 concurrent orders. Faults include worker disconnect, lost response, aborted insert, incomplete journal at commit, conflicting evidence and concurrent reversal. 106 inbox events produced 106 decisions. 81 original receipts totalled R28,228.61 on each side before any resolution of disputes. This is a historical test total, not an available balance.
- The original selector, browser, expected payment, receiver, 130 simulator scenarios, 168 matching checks and 38 offline Ozow and Paystack tests passed. The existing PostgreSQL card ledger, concurrent fee recovery and concurrent capture scripts passed in a separate disposable database using a Node pg adapter for the psql arguments used by those scripts. Separate EFT and Android branches and live payouts were not exercised.

### Restricted StoreNest accounting handoff

The [public settlement wrapper](../supabase/migrations/20261129130000_paystack_api_wrappers_and_order_gate.sql) calls private.record_card_settlement_confirmation. The [cash operation](../supabase/migrations/20261129010000_fix_cash_confirmation_updated_at_ambiguity.sql) requires pay_on_collection. Neither accepts independent PayShap credits. No compatible shared acknowledgement operation was verified. The [test migration](../tests/payshap/migrations/20261212000500_handoff.sql) supplies a restricted method-neutral receipt contract and an isolated consumer. Only the PayShap source adapter is enabled.

Run `NODE_ENV=test node tests/payshap/handoff.cjs` with the existing test prerequisites. Only handoffFixture installs this migration. The automatic [worker](../server/payshap/handoff-test.cjs) polls independently committed stages using separate producer and consumer credentials. No customer or browser input can supply accounting fields.

1. Signed synthetic HTTP evidence passes through the receiver and detector. The exact matched confirmation unlocks the original balanced suspense receipt. That receipt is the durable idempotency key.
2. The producer dispatches a server-derived envelope containing the receipt, environment, actual method, provider transaction, confirmation, order, business, integer cents and currency. A unique receipt, order, confirmation and provider transaction prevent duplicate submissions. The producer cannot acknowledge.
3. The isolated StoreNest consumer accepts only a delivered receipt. Both stages call the locked receipt check again, including Step 6 authority, evidence conflicts, customer order, ownership context and destination checks. Acceptance records a unique immutable acknowledgement with outcome received_in_suspense. An eligible retry returns the original identifier. A rollback leaves prior stages intact for automatic rediscovery.
4. Reversals before either stage exclude that work from retries. Later reversals retain all original identifiers and create a restricted review exception. The acknowledgement records historical receipt only. Order status stays unpaid, attempt stays matched, and fulfilment stays disabled.

[56 handoff checks](payshap-handoff-results.json) passed on PostgreSQL 16.16. Of 70 verified receipts, 69 were dispatched and 68 acknowledged. One reversal preceded dispatch and one preceded acceptance. Another came after acceptance. Debits and credits each totalled R17,465.00. Tests include independent customers, 24 duplicate deliveries, 24 concurrent dispatches, 24 concurrent acknowledgements, 64 independent credits, access denials and forced commit failures with restart recovery. The original 55 suspense checks and preceding regression suites passed separately.

**Remaining dependencies.** Confirm the designated account, supported authenticated bank feed, reference preservation and finality semantics. Bind the interface to a reviewed StoreNest financial consumer with durable idempotency, dispute handling and explicit final paid authority. The local stub shares one PostgreSQL instance. It does not prove cross-service delivery, live bank settlement or production throughput. No production migration or financial release is included.

## Step 8 — Final synthetic verification

**Phase 1 assessment.** The isolated system passed the corrected eight-step scope. [Measured results](payshap-phase1-results.json) and [live integration requirements](payshap-live-integration.md) distinguish local verification from future banking and production work. No live banking integration, settlement, distribution, production consumer or fulfilment was tested or enabled.

Run the previous suites with NODE_ENV=test, then `NODE_ENV=test node tests/payshap/security.cjs` and `NODE_ENV=test node tests/payshap/load.cjs`. Use the Step 3 disposable database prerequisites and local Chromium. Keep hosted and external database variables unset. Both new runners create output under evidence/step8. The database is discarded after each run.

### Security review

- The original expected-payment helper did not independently require explicit test mode. Runtime checks varied between components and a blank hosting flag could pass a truthiness check. The shared test guard now rejects missing test intent, hosting markers and external connection or signing configuration before setup. The client demo also requires the exact loopback origin scheme, host, fixture path and marker. No production receiver route was added to api/paystack.js or vercel.json. All migrations remain in tests. No actual banking credentials or privileged browser credentials were found in the reviewed files. Removed full synthetic attempt and reference logging from two test runners.
- A signed request could age between HTTP authentication and persistence. PostgreSQL now rechecks the 120-second window after the advisory locks. The receiver rejects stale requests. Original transport tests reject forged, altered, malformed, expired, unknown-key, revoked, wrong-audience and wrong-provider events. Only accepted authoritative test credits can match. Replays, conflicts, fresh retries, signing rotation, restart and lost responses retain evidence. Genuine additional credits remain reviewable.
- All 15 private tables had RLS and denied direct anonymous and authenticated access. All 27 functions had fixed search paths and denied anonymous, authenticated and service-role execution. Constraints were validated. Customer actions cannot override amount, identity, reference, destination, verification, acknowledgement or paid state. Local database roles and the issuer remain test trust boundaries. The HTTP verifier is trusted to attest evidence to the narrowly scoped ingestion role. Do not grant that role to untrusted clients.
- The accounting check previously scanned all eligible confirmations per receipt. It now checks the locked matched attempt directly, with the same approved destination, evidence and hold predicates. All previous regression stages passed. The shared table locks and serialized handoff stages remain throughput risks. Review these before any production design.

### Integrated tests and performance

47 security and integration checks covered nine browser checkouts at eight amounts from R0.01 to R10,000.00, including concurrent independent R249.50 orders, delayed delivery, receiver interruption and restart. A R249.49 credit on R249.50 entered review. The integrated fixture recorded 34 decisions from 34 inbox items and R13,606.11 on each journal side. No paid orders, fees or commissions. Reversals and corrections were tested before verification and after each of verification, receipt, dispatch and acknowledgement. In-flight reversal tests at booking, dispatch and acknowledgement preserved history and restricted further processing.

Previous and final suites exercised 24 duplicate sends, 24 detector workers doing transactional matching, 24 concurrent bookings, dispatches and acknowledgements, rollback, competing method, cancellation, expiry, destination and order races. Browser and load database runs are independent. The load runner prepared orders first, then used 24 sending slots and 24 detector workers. Each batch checked every transaction against its order and reference, balanced journal legs, matched counts and a unique acknowledgement. Workload latency is submission to stub commit in ms, with nearest-rank percentiles. Batch elapsed includes completion polling. No bank or browser time is included.

| Credits | Batch ms | Credits/s | Median ms | p95 ms | Maximum ms |
|---:|---:|---:|---:|---:|---:|
| 64 | 528.80 | 121.03 | 373.98 | 498.37 | 514.94 |
| 100 | 725.91 | 137.76 | 471.22 | 585.22 | 604.75 |
| 500 | 6056.46 | 82.56 | 3340.79 | 5539.39 | 5614.84 |
| 1000 | 11112.78 | 89.99 | 9214.74 | 10522.46 | 11047.77 |

### Regression evidence and limits

- Passed selector, checkout, expected payment, connected browser, receiver, simulator catalogue (130), matching (168), suspense (55), handoff (56), 38 offline Ozow and Paystack checks, collection paths, card ledger, concurrent recovery and capture. Separate fixture counts must not be summed as unique live payments.
- EFT at `69946bc831a42efb8d1305b3f5bfc03f3acece3d` passed 11 Node tests, Chromium, checkout concurrency, authenticated HTTP, detection, matching, recovery, 23 reconciliation outcomes and 16 browser credits (12 matches, four expected exclusions, 12 restart retries). Local Node pg adapters supplied psql commands and the two JWT-scoped loopback RPCs because native psql and PostgREST were unavailable. Real branch receiver, simulator, SQL functions, role checks and PostgreSQL ran. Native gateway compatibility was not retested.
- Bank Bridge at `ed196958c2d16b1383b3faa631a1801a49967bc1` passed 14 receiver tests and candidate SQL against a reduced two-store fixture and real EFT migrations in a separate cluster. The [successful push workflow for that exact head](https://github.com/Austen528-afk/StoreNest/actions/runs/48959845001) independently covered financial isolation, debug unit tests, build, lint, emulator and API 35 queue recovery. The Android SDK and emulator were unavailable locally. No physical device or live provider was used.
- These integrations are regression subjects only. PayShap uses no EFT engine, Android listener, SMS, Bridge, Ozow or Paystack processor. Branch sources were inspected and run separately without merging. The production safety review covered repository routing, environment checks, permissions and test effects. No production database or hosted configuration was queried or changed.

## Phase 1 checklist

[Draft PR #226](https://github.com/Austen528-afk/StoreNest/pull/226) · `feat/payshap-realtime-detection` → `main`

Synthetic Phase 1 complete. Steps 1–6 each passed 6/6, revised Step 7 passed 7/7 and Step 8 passed 8/8. Total 8/8 steps and 51/51 tasks (100%). Production disabled.

### Step 1 — Infrastructure inspection and architecture

- [x] Inspect the latest main branch and existing PayShap functionality.
- [x] Create an independent PayShap development branch.
- [x] Establish a dedicated draft pull request.
- [x] Research official PayShap API documentation.
- [x] Define independent system architecture.
- [x] Document integration requirements and limitations.

### Step 2 — PayShap checkout development

- [x] Connect the existing PayShap payment button.
- [x] Create a dedicated PayShap checkout screen.
- [x] Display the order amount and payment instructions.
- [x] Implement back and cancellation navigation.
- [x] Display pending payment status.
- [x] Test desktop and mobile checkout.

### Step 3 — Expected payments and transaction references

- [x] Create dedicated PayShap database tables.
- [x] Generate unique payment references.
- [x] Associate expected payments with customer orders.
- [x] Record expected amounts and payment expiry.
- [x] Implement payment lifecycle statuses.
- [x] Implement database access controls.

### Step 4 — Independent transaction receiver

- [x] Create a dedicated PayShap transaction endpoint.
- [x] Define a provider-independent transaction data format.
- [x] Implement authenticated event reception.
- [x] Validate incoming transaction information.
- [x] Store transaction events securely.
- [x] Implement durable and idempotent acknowledgements.

### Step 5 — PayShap transaction simulator

- [x] Create an isolated simulated PayShap provider.
- [x] Simulate successful incoming payments.
- [x] Simulate delayed and failed payments.
- [x] Simulate incorrect amounts and references.
- [x] Simulate duplicate transaction events.
- [x] Prevent simulated payments from affecting production orders.

### Step 6 — Automatic detection and matching

- [x] Implement automatic incoming payment detection.
- [x] Match transaction references to expected payments.
- [x] Verify amounts, currency and receiving account.
- [x] Verify authoritative payment confirmation status.
- [x] Handle unmatched and ambiguous transactions.
- [x] Implement automatic order confirmation in the test environment.

### Step 7 — Verified payment handoff

- [x] Connect verified payments to the accounting interface.
- [x] Record incoming funds in the transaction ledger.
- [x] Identify the existing StoreNest financial handoff interface.
- [x] Implement a secure verified payment handoff.
- [x] Prevent duplicate financial handoffs.
- [x] Verify payment and accounting acknowledgement transitions.
- [x] Test the complete handoff without transferring real money.

### Step 8 — Security hardening and final verification

- [x] Test forged transaction rejection.
- [x] Test replay and duplicate payment protection.
- [x] Test concurrent payment processing.
- [x] Verify database security and payment system isolation.
- [x] Run complete end-to-end simulation tests.
- [x] Run EFT, Ozow and Bank Bridge regression tests.
- [x] Verify production PayShap remains disabled.
- [x] Prepare live API integration documentation.
