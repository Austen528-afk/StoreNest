# StoreNest Bank Bridge | Step 1 design

Status: design only. A private Android device can report that it saw a notification. Only independent bank verification can authorize a financial transition. Keep the official FNB API integration as the long-term verification path. The phone, the notification publisher and the network can each fail independently.

## Baseline and deployment hold

Based on EFT PR #224 at `69946bc831a42efb8d1305b3f5bfc03f3acece3d`. The four EFT migrations ending in expected_eft_checkout, development_eft_events, development_eft_detection and development_eft_matching implement the following boundaries.

| Existing component | Relevant behavior | Bridge decision |
|---|---|---|
| Storefront and open_expected_eft_checkout | Authenticated checkout creates server-priced pending orders, expected ZAR cents, unique case-sensitive SN reference, expiry and frozen destination in one transaction. One checkout can span several stores. | Reuse checkout and its reference without changing pricing or minimums. |
| server/eft/receiver.cjs and Vercel rewrite | Development-only signed raw body, five-minute freshness, constant-time HMAC comparison, private ingestion RPC. Hosted execution is disabled. | Separate endpoint, keys, role and tables. Never adapt a device receipt into a signed EFT event. |
| Development detector and retry worker | Receipt triggers detection. Durable errors retry under bounded SKIP LOCKED batches. | Reuse concurrency patterns. Bridge gets its own queue, leases and audit trail. |
| Development matcher | Checks reference, amount, account binding, time window, customer and linked orders. Unique claims and conflict history protect existing matches. | Extract or mirror read-only eligibility predicates; never call the claim-producing matcher or insert into its trigger tables. |
| RLS and permissions | Private tables restrict access and RPCs narrow writes. Existing order policies and checkout triggers protect pending EFT orders. | Enforce independent DB permissions even if a receiver or worker has a bug. |
| Paystack and Ozow | Paystack router includes initialization, callbacks, webhooks, capture, reconciliation and release. Ozow has server-side merchant configuration and a One API client. | No provider callbacks, credentials or payout mechanisms are shared with Bridge. |

The root vercel.json at the EFT tip disabled its own branch only among the two EFT/Bridge names. The first Bridge commit adds an exact false entry for feat/bank-notification-bridge before publishing the ref. Retain the hold on all subsequent commits and verify deployment history after PR creation. No hosted migration, endpoint registration, build hook or activation belongs to Step 1.

## Android capture and persistence

Use a separate private Kotlin application. The owner grants notification access in Android settings to a NotificationListenerService declared with the system bind permission. Explain the breadth of this grant on the consent screen and expose its current state. Filter by posting package before inspecting extras, verify the installed publisher's signing identity against an independently verified allowlist, and fail closed on unknown identities or unsupported formats. Obtain package and certificate from a trusted official install before enabling any live parser. Do not infer identity from the app label. Ignore group summaries, debits, authentication messages and other packages. Reject uncertain direction and mixed or sensitive content in memory. Never persist raw title, body, bundle, balances, names, account numbers, passwords, PINs or OTPs; disable payload logging, crash attachments and backup of keys/queue. Do not read SMS, use accessibility or bypass redaction.

Persist a sanitized observation, stable random evidence ID and local source-instance mapping atomically in app-private Room storage before scheduling upload. Keep the callback short, serialize writes off the main thread, measure callback-to-commit loss under process death and reconcile eligible still-active notifications on listener reconnect. Treat replacements of the same posted item as revisions, flag incompatible changes for review; a reused Android notification key alone cannot identify a bank transaction. Distinct callbacks with identical cents or content may represent different payments. Preserve ambiguous observations without making a second payment claim.

Use a unique network-constrained WorkManager drain with bounded batches over Wi-Fi or mobile data, exponential backoff and jitter. Recover orphaned work at startup, first unlock, listener reconnect and periodic maintenance. Retain entries until durable server acknowledgement; distinguish queued, acknowledged, quarantined and retryable states. Target at least 1,000 pending entries plus headroom; never silently evict pending evidence. Flag storage pressure and failed writes locally. No continuous polling or blanket battery exemption. Test locked and screen-off reception, Doze, OEM battery restrictions, first unlock after reboot, force-stop and revoked access. A powered-off phone cannot capture a callback. Report gaps instead of promising reconstruction.

## Evidence contract v1 (proposed)

POST /api/bank-bridge/v1/evidence over TLS, one bounded UTF-8 JSON object per request (maximum 4 KiB). Accept only the listed fields, reject duplicate JSON keys, floats, unknown versions and oversized bodies. Example below is synthetic normalized output. It describes no real Capitec notification format.

```json
{
  "version": 1,
  "evidence_id": "c616644f-14bb-4090-b2c5-51e17e58a7a8",
  "source": "android_notification",
  "bank": "capitec",
  "direction": "credit",
  "currency": "ZAR",
  "amount_cents": 3500,
  "reference": "SN0123456789ABCD",
  "posted_at": "2026-12-10T15:00:00Z",
  "captured_at": "2026-12-10T15:00:01Z",
  "parser_version": 1
}
```

All keys required. Version and parser version are positive supported integers. Evidence ID is a UUIDv4 generated once per observation. Source, bank, direction and currency are closed enums with the values shown. Cents must be a positive integer within the checkout storage range and JSON safe-integer range. Reference is null or one exact checkout token matching ^SN[0-9A-F]{14}$; missing, truncated or ambiguous reference yields null. Never infer a reference from nearby orders. Times are UTC RFC3339 observations, never bank settlement timestamps. Server assigns receipt time, device ID, bound receiving destination and trust class from authenticated context. A client cannot supply a customer, order, account binding, settlement status or match result.

Operator enrollment binds one device public key to one privately verified receiving destination through a single-use expiring challenge and proof of key possession. Keep private signing keys in Android Keystore, prefer hardware-backed keys, disable export, rotate and revoke per device. Keep registration separate from ingestion. For v1 sign method, exact path, device/key identifiers, request timestamp, a fresh 128-bit nonce and SHA-256 digest of exact body bytes with the registered P-256 key (ECDSA/SHA-256). Use a fixed versioned newline-separated canonical UTF-8 header format, reject embedded separators and allow five minutes of clock skew. Re-sign each retry using a fresh nonce, unchanged evidence ID and identical body. No shared bank HMAC, Supabase service key or database login on the phone.

## Cloud processing and recovery

1. A dedicated Vercel receiver bounds request size and rate per IP and device, verifies signature, freshness, device status and key binding. Recheck revocation in the commit transaction. Under a restricted role, atomically consume the unique device nonce, insert private evidence (unique device ID + evidence ID, with immutable body digest), append audit and enqueue work. Retain nonces beyond the entire freshness window. Return 202 only after commit. A fresh signed retry of identical evidence returns 200 with its original receipt. A reused nonce is rejected. Same ID with changed content returns 409 and creates a deduplicated conflict record. Retry network errors, 429 (respect Retry-After) and 5xx; quarantine invalid content, halt on revocation and surface enrollment or clock faults.
2. A separately scheduled bounded worker claims due rows using SKIP LOCKED, expiring leases and attempt tokens. Finalize decision, audit and queue completion atomically only while owning the lease. Retry transient errors with capped backoff; retain exhausted jobs for operator redrive under original IDs. Crash after receipt, lost ACK, concurrent workers or repeated redrive must converge on the same stored decision. Separate restricted roles for registration, ingestion, matching and review; deny public, anon and authenticated direct table access. Apply RLS and explicit grants. Project only necessary expected-payment facts through a narrow read function. Deny all writes to EFT events, claims, orders, balances, escrow and fulfillment tables. Audit state changes, revocation and operator access. Restrict evidence retention by approved policy; keep dedupe tombstones through the supported retry horizon and reject older redrives outside it.
3. Compare exact case-sensitive reference, integer cents, ZAR, device-bound destination snapshot and pending linked orders. Cross-check customer ownership via the expected payment. Conflicting, delayed/out-of-window or ambiguous evidence goes to review. If exactly one eligible checkout exists, record a private candidate with status `detected_awaiting_independent_verification`. Candidate identifiers link evidence to the checkout and its full order set. Serialize competing candidate decisions per checkout; retain competing evidence for review. Never reserve a verified claim, set paid/unpaid, fulfill, release seller funds, credit balances or release escrow. Keep duplicate evidence from other devices visible to reviewers without creating financial effects. A verified provider must still be able to process the genuine payment independently.

Signed heartbeats carry only device/key identity, app/parser versions, listener and permission state, queue depth, oldest pending age, last successful upload and capture/storage health. Rate-limit and expire heartbeat freshness independently. Stale means visibility is impaired. Limit review access, keep identifiers out of general logs and expose aggregate queue age, backlogs, retries, conflicts and dead letters.

## Coverage, tests and release gates

Per bank and destination, version the configured threshold in cents, currency, effective date and boundary evidence. Capitec currently offers push or SMS with a reported minimum setting of 3000 cents. Use push. Test 2999, 3000 and 3001 cents under owner supervision before declaring coverage; equality is unknown. Missing evidence at any amount leaves checkout pending for independent reconciliation. No production checkout change.

| Layer | Test and acceptance criteria |
|---|---|
| Synthetic Android capture | For each burst size 1, 5, 20, 40, 100, 500 and 1,000 record emitted callbacks, durable rows, source revisions and gaps. Restart offline with at least 1,000 pending and confirm every committed ID survives reboot/unlock. Test same amount/different references, missing references, group updates, screen off, redaction, unrelated apps, listener loss, disk full and process death. Verify forbidden fields never enter logs, queue or requests. |
| Cloud throughput and durability | Run each burst at concurrent arrival. Count sent IDs, acknowledgements, unique rows, processed jobs, retry backlog, conflicts and latency percentiles. Inject disconnect after commit, restart workers mid-lease, overlap drains, delay/reorder deliveries and redrive. Require one durable receipt per unique ID, deterministic duplicate handling, no stranded acknowledged jobs, wrong-customer matches or financial writes. |
| Security and isolation | Test revoked/rotated keys, expired/reused nonce, modified body, malformed or oversized input, duplicate keys, conflicting IDs, cross-account reference, rate limits and role permissions. Seed identical amounts and multi-store baskets. Compare financial tables and authenticated-event/claim counts before and after. Independent verified fixtures must still match after Bridge evidence. |
| Real bank delivery | With consent, separately compare verified bank credits, actual posted notifications, listener callbacks, durable Android records and server receipts using redacted counts and timing. Record phone model, OS, app version, settings, lock and network state. Measure omissions, coalescing and threshold boundary. Synthetic success cannot establish Capitec delivery at any burst size. |

Step 2 builds the private app shell, consent/status UI, listener lifecycle, device identity and synthetic test harness under the hold. Begin with live source allowlist empty and production transmission disabled. Keep real parsing, cloud receiver, full offline retries, EFT candidate integration, hardening, stress tests and controlled activation in Steps 3–9 respectively. Obtain a test handset/profile and private signing plan; an owner-approved redacted notification sample and verified package/signing identity gate live parsing. A live sample is unnecessary for the synthetic shell.
