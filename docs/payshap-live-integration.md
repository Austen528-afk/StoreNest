# StoreNest PayShap live integration readiness

12 December 2026 · Phase 2 merchant API discovery · Production disabled

**Release decision.** Keep PayShap unavailable outside the isolated checkout. There is no approved live source, receiving destination or production acknowledgement consumer in this implementation. No bank capability, fee, latency or transaction limit is inferred from a fixture.

## Payment path and ownership

StoreNest requests payment through the merchant interface. A customer authorises the transfer in their banking application. Money must settle directly into the designated StoreNest receiving account. The authorised data source reports credits. StoreNest verifies them and owns the accounting handoff, financial distribution, reconciliation and final order authority. Reject designs that require an intermediary to control downstream distribution or that only report payment request approval.

Before selection obtain written confirmation of the account holder, account type, supported payment rail, direct settlement, fee payer, gross versus net reporting, reversibility, timing and any limits. Confirm the receiving and onward-payment model with the bank and qualified advisers. Resolve merchant eligibility, necessary permissions, registration, safeguarding, privacy, retention, dispute and financial reporting obligations. No legal or commercial clearance is implied here.

Prefer online onboarding with public specifications, self-service sandbox and credentials. Score each candidate using documented field coverage, authenticated credit visibility on this exact account, historical access, reference fidelity, costs and required consultations. Keep an evidence register with specification version, tested responses, dates, owner and outstanding questions. A sandbox success alone cannot establish receiving account access.

## Evidence contract

Every row below is required before an automatic match, except the lifecycle feed which remains required throughout operation. If a notification is incomplete, use it only to initiate a supported authenticated lookup. Join supplementary data by stable provider and account identifiers. Preserve both observations and their provenance. Never join solely by amount or timestamp.

| Evidence | Minimum acceptance and permitted enrichment |
|---|---|
| Source identity, environment and transaction ID | Authenticate source and account scope. Require a stable financial transaction key independent of delivery retries. A webhook event ID can retrieve that key. |
| Receiving account | Exact approved destination and version, supplied by the source or unambiguously bound to the authenticated account-specific query. Keep configuration server-side, versioned and independently reviewed. |
| Reference | Exact supported reference for one active order. Confirm case, spacing, character set, length, truncation and which receiving-side field survives each payer bank. Obtain the original via transaction detail when necessary. |
| Amount and currency | Exact positive integer ZAR cents. Parse a documented decimal representation without floating-point rounding. Obtain gross credit and explicit fee data if reporting is net. No inferred fee deduction. |
| Direction and rail | Explicit incoming credit classified as PayShap from transaction detail or a documented equivalent. An indistinguishable transfer requires review. |
| Finality and time | Authoritative credited status with documented meaning, effective transaction instant, offset, precision and source time. Preserve original, observed and committed times separately. |
| Reversals and corrections | Retrieve lifecycle event IDs, original transaction linkage, corrected fields, time and ordering or version. Continue monitoring after acknowledgement. |

Missing, inconsistent or non-final information stays pending or under private review. A reference identifies an order and cannot prove payer identity. Confirm whether third-party payments are allowed. Reject fuzzy matches, combined partial credits and ambiguous additional credits. Keep every genuine credit available for reconciliation.

## Authentication and transport

- Implement only the selected provider's documented authentication. Candidate mechanisms include signed callbacks with a specified canonical message and key ID, mutual TLS, or scoped OAuth credentials for read-only account history. Confirm transport security, audience, account scope, expiry and revocation. Where a callback lacks authoritative signatures, verify every transaction with the authorised query before acceptance.
- Store credentials in a managed secret store accessible only to the live adapter. Use distinct production identities, network paths, database roles, signing trust and audiences. Never import the synthetic test issuer, keys, fixture environment, loopback HTTP server or test migrations. Keep key versions and approval history. Test rotation overlap, revocation, clock skew and rejection of stale requests.
- For callbacks, authenticate bounded original bytes before processing, enforce documented freshness and unique nonce or replay identifiers, and durably commit the inbox before replying. A legitimate retry returns the original receipt. Same identifier with changed evidence creates a conflict. Separate transaction uniqueness from delivery uniqueness.
- For polling, confirm authorised endpoints, scopes, page order, stable cursors, lookback window, rate limits and historical retention. Persist a high-water mark only after all page evidence commits. Use overlapping windows, deduplication, backoff with jitter and documented retry-after handling. Restart from the last committed cursor. Detect gaps and backfill before enabling automatic matches again.
- Measure actual credit-to-source, source-to-inbox, inbox-to-match, checkout display and accounting acknowledgement latency independently. Establish service targets from bank evidence and tests. Phase 1 load numbers omit bank delivery.

## StoreNest integration and operational controls

Review deployed PostgreSQL version, live schema, grants, RLS, constraints, order states, indexes and tenant boundaries against a sanitised staging copy. Design separate reviewed production migrations and a rollback plan. Test least-privilege workers, statement timeouts, recovery, lock contention, backups and restore. Replace the fixture's table-wide evidence locks with a proven production concurrency strategy. Test race ordering, queue saturation, partial outages and cross-service retries.

Use the immutable receipt ID as the downstream idempotency key. The StoreNest consumer must durably record the received envelope and return the same authenticated acknowledgement for a retry. Recheck destination, order, amount, finality and holds immediately before acceptance. Maintain distinct verified, booked, delivered, acknowledged and final paid states. Only StoreNest can authorise a paid transition and fulfilment under its approved controls. An acknowledgement of suspense alone cannot release an order. A reversal must place a hold, alert reviewers and preserve all entries. Financial corrections belong to StoreNest's approved compensating process.

Reconcile the bank history to inbox, unmatched evidence, suspense receipts and consumer records by account, transaction, currency, count and amount. Investigate missing rows, unmatched funds, duplicate IDs, rejected signatures, late reversals and delayed acknowledgements. Alert on oldest unprocessed age, event lag, stale cursors, repeated retries, unbalanced journals and receipt-to-acknowledgement gaps. Restrict review access, log actor and reason, redact identifiers and exclude secrets and raw evidence from ordinary logs.

## Phase 2 implementation checklist

Phase 1 core 51/51. UI 7/8 pending owner confirmation. Phase 2 has 0/7 approved steps. Step 1 research is ready for owner review, with four of eight discovery items confirmed.

### Step 1 merchant API discovery

[Merchant evidence, provider comparison and eight-item checklist](payshap-merchant-discovery.md)

The owner prioritised a merchant interface over individual account feeds. This replaces the earlier FNB and Capitec shortlist. No receiving institution or account type is committed. Standard Bank's merchant catalogue is the first technical reference. Confirm the provider's eligibility and cost requirements before any enrolment. Defer real bank details until after synthetic development and provider sandbox verification. Escalate incompatible prerequisites to the owner.

[Step 1 follow-up](payshap-merchant-discovery.md#owner-access-instructions-for-later-review) records the owner access paths, provider eligibility gaps and verification conditions. The published Standard Bank business route uses its own business account. External settlement for the merchant API remains unresolved. Neither provider has demonstrated all four remaining requirements. No enrolment or provider testing is authorised by this review.

### Step 2 validation cases to retain

Use only an approved independent sandbox. Capture redacted results for a R59.00 credit with a unique reference, one-cent underpayment and overpayment, wrong reference, reference truncation, wrong destination, missing rail, pending credit, repeated delivery, two distinct credits with the same reference, missing notification recovered through history and a linked reversal after acknowledgement. Replay must preserve one confirmation. A second distinct credit must remain available for reconciliation. Missing authority must prevent automatic confirmation.

### Approval checklist

- [ ] Review merchant API discovery and approve a feasible sandbox route, direct settlement requirements and credit evidence contract. Record unresolved eligibility conditions.
- [ ] Obtain independent sandbox credentials and validate reference preservation, confirmation semantics, retries and reversal history.
- [ ] Build the provider adapter behind separate disabled controls for ingestion, matching, handoff and final paid authority. Retain the isolated synthetic suites.
- [ ] Validate production schema compatibility and the real StoreNest consumer in staging, including retry after lost acknowledgement and a reversal at each boundary.
- [ ] Approve monitoring, access, reconciliation ownership, rate limits, incident procedures and disaster recovery. Record tests and sign-offs.
- [ ] Obtain receiving account, commercial, regulatory and direct settlement approvals. Only after explicit activation approval, start with a limited read-only comparison against authorised account history. Resolve discrepancies before enabling further stages individually.
- [ ] Rehearse rollback. Stop new checkouts and downstream release first. Preserve evidence and cursors. Quarantine uncertain work, revoke compromised access, reconcile gaps and replay by original identifiers only after approval. Never delete original postings or automatically issue refunds.
