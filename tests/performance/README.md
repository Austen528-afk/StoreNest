# StoreNest Phase 3 performance comparison

The feature branch workflow compares four application trees on the same runner:

- Original implementation: `a869ba25e5e61d8b325894f8f1977b0d567cd59c`.
- Previous optimization: `60e8c842747864991f6666961db28f7c66ecfd92`.
- Phase 2: `75170ae1f07d994267a91f8f338d83e3e88d10aa`.
- Phase 3: the commit that triggered the workflow.

It runs five independent clean anonymous browser samples per version and network profile. Each source tree is served by the same temporary local Brotli-capable server. The primary readiness time is captured when the marketplace search, menu and first category control are visible and enabled. The benchmark navigates to the document commit and measures readiness without waiting for the full `load` event.

The workflow also compares the Phase 2 and Phase 3 business-owner message data flow in a real browser using a synthetic read-only Supabase client. It records startup and message-open request counts and message-list readiness while each mocked database read has the same fixed delay. This isolates frontend request sequencing without contacting Supabase or reading private account data; the result is a controlled comparison, not field latency.

Profiles model desktop broadband, mobile 4G and mobile slow 3G with defined latency, bandwidth, CPU throttling and `navigator.connection` values. Each sample records cold and returning startup, navigation timing, FCP, LCP, CLS, long tasks/TBT, requests and response sizes. Chat Centre first and second opening are measured on every sample; interface acknowledgement is separated from the message list completing its loading state. The first sample per version/profile checks menu operation and offline shell access. Phase 2 and Phase 3 run category browsing, matching public search and available storefront navigation in all five samples per profile; baseline and previous versions run those journeys in the first sample per profile. Search is seeded by the displayed name of a category result, then verifies that the same business slug appears in search results. Only timing, request counts, match status and image host category are recorded.

For the first storefront product image, the workflow records when its URL is assigned, Resource Timing request/response milestones when exposed, decode completion and a visible render opportunity after two animation frames. The last value is not a direct measurement of display hardware presentation.

The browser harness blocks every non-read request except these three explicitly reviewed public, read-only SQL RPCs, which use stable `SECURITY INVOKER` functions and existing RLS:

- `search_storenest_businesses`
- `browse_storenest_category`
- `latest_storenest_category_items`

They allow anonymous public listings and their public image URLs to load so storefront image origins can be observed, including Cloudflare R2 where a listing uses it. The main cold/returning comparison disables the browser HTTP cache to keep network requests comparable; a separate mobile 4G check enables it and records browser cache hits across two storefront visits. The test does not call customer order, booking, payment, inbox, mutation or authorization endpoints. No request or response body or image URL is saved in the report.

The service-worker browser checks start with both the original and previous optimized workers, open multiple tabs, force an update with one deliberately unsafe shell response, verify the old shell remains usable, then retry with the current shell. The new worker must wait while old tabs remain open; after they close, the browser verifies activation, obsolete-cache deletion, unrelated-cache preservation, cache exclusions, offline reopening and reconnection. This avoids forcing a controller change or page reload during an active session. The separate Save Data check verifies that idle and focus preloads are suppressed while an explicit Chat Centre click still loads the feature.

The workflow writes JSON and a progress report after every startup sample. If later scenarios fail or the job is interrupted, the upload step still preserves the partial observations and identifies which checks completed.

## Output notes

`report.md` contains medians, p25–p75 ranges and successful sample counts. `results.json` contains raw per-run timings, route and network summaries, image cache observations, and each service-worker check. Chat acknowledgement records the loading cue or open panel, while usable time waits for the message list to leave its loading state. These scripted action timings are not field INP. Cross-origin byte counts may be unavailable when the provider does not expose `Content-Length` or Resource Timing data.

These are laboratory measurements, not real South African handset data or Vercel edge timings. Authenticated operations, logout and account switching are not exercised without an authorized isolated test account. No checkout, order, booking or payment submission is run.

## Local invocation

Install the pinned Playwright/Chromium runner, then provide the three source trees:

```sh
STORENEST_PLAYWRIGHT_MODULE=/absolute/path/to/node_modules/playwright \
STORENEST_PERF_RUNS=5 \
node tests/performance/compare.cjs /path/to/original /path/to/previous-optimization /path/to/phase2 /path/to/phase3
```
