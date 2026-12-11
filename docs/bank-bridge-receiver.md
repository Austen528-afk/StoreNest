# Bank Bridge Step 4 | Local synthetic receiver

The two raw-body POST routes use the existing API dispatcher. The standalone development server accepts their exact paths at 127.0.0.1:54334. Hosted execution is disabled. A receipt identifies an unverified synthetic observation. Ingestion has no order, escrow, seller balance, payout or authenticated EFT event operation.

## Local operator provisioning

The current enrollment, rotation and lost-device procedure is in [Step 7 operator and evidence protection](bank-bridge-security.md). Use the full disposable fixture workflow to apply the receiver, candidate and security migrations. The local receiver listens on loopback only. Give it BRIDGE_RX_PASSWORD and, during approved enrollment, BRIDGE_ENROLL_PASSWORD. Keep the operator and review passwords in their own processes.

## Signed bytes

Use P-256 ECDSA with SHA-256 and ASN.1 DER signatures. Encode each ordered list below as UTF-8 strings joined by one LF, without a trailing newline. Device and destination identifiers use canonical lowercase UUIDv4. Key identifiers are 64 lowercase hex characters, the SHA-256 fingerprint of DER SPKI.

| Proof | Ordered lines |
|---|---|
| Enrollment | storenest-bridge-enroll-synthetic-v1, POST, /api/bank-bridge/v1/enroll, device UUID, destination UUID, key fingerprint, 64-character lowercase hex challenge |
| Evidence | storenest-bridge-synthetic-v1, POST, /api/bank-bridge/v1/evidence, device UUID, key fingerprint, 10-digit Unix timestamp in seconds, fresh 32-character lowercase hex nonce, lowercase SHA-256 hex digest of the exact body bytes |

Send Content-Type application/json and one each of X-Bridge-Device, X-Bridge-Key, X-Bridge-Algorithm (ES256-DER), X-Bridge-Timestamp, X-Bridge-Nonce and X-Bridge-Signature (standard padded Base64). The Android debug signer implements both lists. The test relay sends the Android output unchanged from the host. The APK retains its internet permission exclusion.

The evidence body follows [the Step 1 contract](bank-bridge-architecture.md). The receiver enforces a 4 KiB limit, strict UTF-8, a flat scalar schema and unique decoded keys. Versions and integer cents must be unsigned integer tokens. Timestamps are UTC, with up to nine fractional digits. Observation order must be consistent and capture can be at most five minutes ahead. Delayed evidence can use a fresh signature. Observation time has no settlement meaning.

## Acknowledgment and isolation

| HTTP | Meaning |
|---|---|
| 202 | PostgreSQL committed the evidence, queue, nonce and audit entry. The reply contains a receipt UUID and synthetic_unverified provenance. |
| 200 | Identical exact bytes for this device/evidence ID with fresh authentication. The original receipt is returned. |
| 409 | Changed bytes for the same device/evidence ID. The original stays immutable and the distinct conflict digest is recorded once. |
| 400 / 401 / 413 / 415 | Malformed evidence or headers, failed authentication/replay, size violation or unsupported encoding. |
| 429 / 503 | Rate limit or storage unavailable. Honor Retry-After on 429. Re-sign the original bytes with a new nonce on retry. |

The registry assigns one destination per device. The database locks that device, rechecks key status and freshness, consumes the nonce and commits atomically. Nonces are kept indefinitely in this development step. The loopback process allows 240 attempts per peer per fixed minute. PostgreSQL limits each device to 120 consumed nonces per rolling minute across processes. The local server also bounds connections, headers and timeouts. RLS is enabled on all nine private tables. Only the non-login owner owns them. Runtime roles receive schema usage and explicit routine execution. The receiver has no table DML grants. No queue worker, candidate matcher, hosted deployment, Android uploader or automatic financial transition is included.

## Verification

The branch workflow provisions disposable PostgreSQL and the existing StoreNest historical financial schema, runs the Node HTTP/database suite and existing Node regressions, builds both Android variants and runs lint. On an Android 35 emulator it retains the Step 3 checks, then relays the debug device's signed challenge, evidence, replay and re-signed evidence to the loopback receiver. The local test harness compares application-table snapshots and tests transaction rollback, lost acknowledgment, concurrent requests and key lifecycle. Step 5 will test Android persistence, retries, cancellation and recovery across network interruptions and reboots.
