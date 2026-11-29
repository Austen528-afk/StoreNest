# StoreNest performance comparison

The feature branch workflow compares two checked-out source trees on the same GitHub-hosted Linux runner:

- Original: `a869ba25e5e61d8b325894f8f1977b0d567cd59c`.
- Optimized: the workflow commit on `feat/app-preload-optimization`.

Each tree is served from an ephemeral local HTTP server using the same Brotli-capable static-server code. This isolates application changes from Vercel edge location, deployment protection, and production traffic. It does not measure Vercel response latency or represent a handset physically located in South Africa.

## Conditions and outputs

The workflow runs three independent clean-browser samples per build under desktop broadband, mobile 4G, and throttled mobile 3G profiles. Each sample records cold and returning startup, homepage interaction readiness, navigation timing, FCP, LCP, CLS, long tasks and TBT, script/task duration where Chromium exposes it, request counts, response sizes, and Supabase and R2 request counts. The first sample per build/profile also measures menu and Chat Centre opening, basket/customer-account/owner-login-shell navigation, category browsing, available public storefront navigation, and offline shell access. The separate cache-upgrade and Save Data checks run once per build.

`performance-report.md` contains medians and run ranges. `performance-results.json` contains per-run observations, conditions, and cache checks. The artifact is uploaded by the workflow.

`menuOpenMs` and `chatOpenMs` are individual scripted interaction timings, not INP. Event Timing observations from those actions are not reported as a page-session INP score. `timingTransferBytes` is same-origin Resource Timing; `contentLengthBytes` is the response body size known from response headers. Cross-origin browser timing may be hidden by the provider, so the two fields are kept separate.

## Safety and coverage boundaries

Each sample starts with a clean anonymous browser context. The test runner aborts all `POST`, `PUT`, `PATCH`, and `DELETE` requests and performs no checkout, order, booking, or payment actions. The application may make read-only public catalogue requests to the existing Supabase project and load publicly published R2 images. The output contains counts and sizes only; it does not store request URLs, business data, or response bodies.

The workflow also checks service-worker installation and update from shell v71 to v73, removal of the old StoreNest shell cache, preservation of unrelated caches, an offline homepage reload, and that API, `private`, `no-store`, and authorized probe responses are not placed in the app-shell cache. A separate Save Data check verifies that a synthetic storefront-intent probe does not start preloading.

No isolated authenticated test account was supplied. Session restoration, private orders and bookings, logout/account switching with real sessions, and account-specific dashboards therefore remain outside this anonymous lab run. No production deployment, database schema, or payment operation is changed by the workflow.

## Local invocation

Install the same pinned Playwright version and Chromium, then run the script with the two source directories:

```sh
STORENEST_PLAYWRIGHT_MODULE=/absolute/path/to/node_modules/playwright \
STORENEST_PERF_RUNS=3 \
node tests/performance/compare.cjs /path/to/baseline /path/to/optimized
```
