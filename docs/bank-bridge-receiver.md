# Bank Bridge Step 4 | Local synthetic receiver

The two raw-body POST routes use the existing API dispatcher. The standalone development server accepts their exact paths at 127.0.0.1:54334. Hosted execution is disabled. A receipt identifies an unverified synthetic observation. Ingestion has no order, escrow, seller balance, payout or authenticated EFT event operation.

## Local operator provisioning

1. Use a disposable PostgreSQL instance bound to 127.0.0.1:55432 with SCRAM authentication, WAL and fsync enabled. Create a database named bridge_step4_dev. From the repository root run `npm ci --ignore-scripts --prefix server/bank-bridge`. Apply `server/bank-bridge/migrations/001_synthetic_receiver.sql` **only to that local database** as its administrator. The file lives outside the hosted migration sequence and checks the database name.
2. Enable LOGIN for bridge_admin_local, bridge_enroll_local and bridge_rx_local in that database's disposable cluster and give each a separate locally generated password using psql's interactive password prompt. These roles start NOLOGIN. Give the receiver process only BRIDGE_RX_PASSWORD and, during a provisioning window, BRIDGE_ENROLL_PASSWORD. Give the operator process only BRIDGE_ADMIN_PASSWORD. Keep each secret in its process environment. Never use a service-role key or bank HMAC secret.
3. Set NODE_ENV=development and BRIDGE_DEV_RECEIVER=enabled in the local processes. BRIDGE_DEV_ENROLLMENT=enabled is required for operator commands and redemption. Start `node server/bank-bridge/local.cjs`. Keep it on loopback. Requests with forwarded headers, a non-loopback peer/Host, or hosting markers are denied. Production builds have no Android upload path.
4. Privately verify the synthetic receiving destination out of band, then run `node server/bank-bridge/operator.cjs approve-test-destination`. Keep the returned opaque UUID mapped to that approved destination in the operator's private records. The database stores no account details. Verify the device's displayed SHA-256 fingerprint over the DER SubjectPublicKeyInfo by an independent channel.
5. Run `node server/bank-bridge/operator.cjs issue DESTINATION_UUID FINGERPRINT`. Transfer the returned fields privately to that device. The assigned device UUID, destination, key and random challenge token are bound together. The database stores only the token hash and a three-minute expiry. Capture output privately and avoid terminal transcripts or logs. The test fixture signs the challenge offline with Android Keystore.
6. Relay the signed enrollment object to `POST /api/bank-bridge/v1/enroll` within the window. Its exact fields are device, destination, key, token, spki and proof. spki and proof use standard padded Base64. A successful redemption returns 201. The registration role can only redeem an existing challenge. Issuance, destination approval and revocation have no HTTP endpoint. Close the enrollment window and restart the receiver without enrollment credentials.
7. To rotate, independently verify the new key and run `node server/bank-bridge/operator.cjs issue DESTINATION_UUID NEW_FINGERPRINT EXISTING_DEVICE_UUID`. Redemption atomically retires the old key. A replacement challenge closes earlier outstanding challenges. To revoke, run `node server/bank-bridge/operator.cjs revoke DEVICE_UUID` in the operator environment. Revocation closes outstanding challenges and keys. Re-enrollment requires a new approved identity.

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
