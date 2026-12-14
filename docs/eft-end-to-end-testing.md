# EFT Step 8 verification

Step 8 passed on 10 December 2026 using Chromium, Node 24, PostgREST 12.2.3 and disposable PostgreSQL 17.12. Testing used synthetic identities, accounts and transactions throughout.

## Customer checkout through matching

Twelve synthetic customers used the checked-in storefront form, payment selector and checkout handlers in Chromium. The fixture supplied signed-in identities and baskets. Each customer’s checkout RPC went to local PostgREST with an authenticated JWT carrying that customer's subject. PostgreSQL priced the basket and supplied the bank details, amount and reference shown on screen. The simulator used those displayed references to submit concurrent signed credits through the local receiver.

Six R35 checkouts each produced one kota order. Six R50 checkouts each produced a R35 kota order and a R15 drinks order. All 12 references were distinct. Each authenticated credit had one detection and claim, with the correct customer, amount and order IDs. All 18 orders stayed awaiting payment and all 12 expected payments stayed pending. Replaying all 12 credits after restarting the receiver preserved the evidence, decisions and claims.

Of 16 distinct credits in this cohort, 12 matched, three were stored with the expected non-match outcomes (wrong reference, wrong amount and pending), and one invalid signature was rejected before storage. There were zero unexpected failures. The 12 replays are additional deliveries of the original credits.

| Successful local matches | Minimum | Median | P95 | Maximum |
|---:|---:|---:|---:|---:|
| 12 | 3.44 ms | 8.66 ms | 25.46 ms | 25.46 ms |

Timing runs from local HTTP request arrival through response finish, including signature verification, detection, matching and database commit. P95 uses nearest rank. The measurement excludes the bank's notification delay and covers a small local concurrency run.

## Regressions and isolation

All 231 Node regression tests passed, with zero failures or skips. The existing simulator, receiver, checkout concurrency, 23 matching expectations, historical migration replay (75 migrations), financial concurrency, Paystack, Ozow, booking and Chromium checkout/selector suites passed. The integration tests cover a connection interrupted midway through the body, concurrent duplicates, competing claims, pending/settled/reversed events, stale or malformed evidence, out-of-order delivery, retry worker interruption and automatic recovery from temporary database errors.

The supplemental full-schema test matched a synthetic credit against an approved synthetic product and compared every row in public and private application tables and the non-detection tables in storenest_private before and after matching. This included the seeded historical fee balance. The application snapshots were identical. The matching path has no business notification or payout step.

## Repeat locally

Run the existing isolated receiver suite with `EFT_BROWSER_E2E=1 bash tests/postgres/run-eft-receiver.sh`. Supply the disposable cluster and loopback services described in the receiver documentation, with Playwright and Chromium installed. Set `CHROMIUM_PATH` to use a specific Chromium executable. The full-schema isolation test runs separately with `psql -X -v ON_ERROR_STOP=1 -f tests/postgres/eft-full-schema-isolation.sql` after the full booking migration replay and its historical financial fixtures.

## Step 9 prerequisites

The four EFT migrations cover expected checkout, development events, detection and matching. A future environment needs an operator-verified receiving destination, the account lookup RPC, and a verified binding from the provider's account identity to that destination. The local receiver requires its scoped ingestion token, development signing key and loopback PostgREST. PostgreSQL processes healthy events synchronously. Automatic recovery requires the supervised retry worker with its dedicated login and psql.

Live integration still requires an authorized bank data source, scoped live credentials, provider-specific authentication, stable transaction identities, documented settlement and reversal semantics, and a way to recover missed notifications. The development receiver is intentionally closed in hosted environments. Bank latency, outages, recovery guarantees and production throughput remain unverified. The internal detection system is ready for provider integration work once those prerequisites are available.
