# Step 5 · synthetic offline delivery

Room v3 keeps the original observation and a separate upload row. A SQLite insert trigger commits the evidence UUID and its exact UTF-8 BLOB in the same transaction as the source row. The v2 migration backfills historical bodies and preserves known revision conflicts. New occurrence conflicts quarantine the upload row and fence off any stale worker. No step deletes pending data. An insertion failure rolls back both writes. A local storage error can mean a callback was missed.

A worker claims a due row under a transaction, gives it a random lease token and increments the attempt count. A lease expires after 90 seconds. Completion checks the token and state. Each HTTPS attempt signs a new nonce, current Unix timestamp and hash of the persisted bytes. Only a 200 or 202 carrying the synthetic provenance, matching ID and digest, and a canonical UUID receipt can acknowledge the local row. Step 4 receipts gain two additive fields, evidence_id and body_sha256. The receipt is durable locally.

| Condition | Local outcome |
|---|---|
| Timeout, interrupted connection, 503 | Retry with capped exponential jitter. Receiver cooldown applies across the queue for rate limits and storage failures. |
| 429 | Wait at least Retry-After, including HTTP-date form. |
| Invalid receipt, 409, invalid evidence | Quarantine for review. Keep the original bytes. |
| 401, key change or TLS identity failure | Pause enrollment for diagnosis. A local operator can explicitly resume after checking the clock/key or confirm permanent revocation. A 401 alone does not identify the cause. |
| Confirmed revocation | Block pending deliveries for the device, including subsequent inserts. |

Unique, network-constrained WorkManager drains process up to 12 rows per invocation. A separate delayed wake handles retry deadlines. Enrollment, app startup, capture and listener reconnect schedule work; periodic recovery covers a crash between a Room commit and scheduling. Execution can be delayed by Doze, battery policy, force-stop, first unlock or missing connectivity. QueueHealth supplies local aggregate counts, age timestamps, enrollment state and error categories for a future heartbeat. No hosted heartbeat exists.

## Reproducing the disposable lab

Use the branch workflow for the full PostgreSQL setup, provisioning, APK builds and recovery checks. Its second debug build requires both the bridgeQueueLab Gradle property and BRIDGE_LAB_CERT (Base64 DER public certificate). It has a separate .lab application ID and grants internet permission only in that explicit build. The client accepts one fixed HTTPS endpoint on 127.0.0.1:54335 through adb reverse. TLS uses the build-specific disposable trust anchor and standard IP SAN verification. Redirects, proxies and implicit HTTP retries are disabled. Private TLS and enrollment keys are never packaged. Ordinary debug and release APKs retain the internet-permission exclusion. Rebuilding with a new anchor requires a new lab APK.

The lab enrollment dialog accepts the operator challenge described in the receiver guide, checks its fingerprint, signs the proof with Android Keystore, and stores the device binding after successful TLS redemption. One sandbox cannot deliver outstanding evidence under a different device ID. The integration test owns its isolated installation and clears its capacity-only data before provisioning an independent transmission cohort.

Server receipts record synthetic observations. No financial operation follows acknowledgment. Real Capitec compatibility, physical phone behavior and hosted connectivity remain outside this test.
