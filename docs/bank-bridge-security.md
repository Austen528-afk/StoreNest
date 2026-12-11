# Step 7 operator and evidence protection

## Review inventory

| Priority | Finding at the Step 6 head | Mitigation |
|---|---|---|
| High | An opaque destination could be issued before its independently checked identity was bound. Legacy bindings had no expiry. | A single approval transaction compares independently obtained input to the local checkout configuration. Version 1 approvals last 30 days. Enrollment and key activation require current approval. Legacy bindings require fresh approval. |
| High | The operator CLI printed the enrollment token, and a failed emulator subprocess could echo its arguments. | Exclusive private handoff file, generic command failures and aggregate diagnostics. |
| Medium | Enrollment credentials could redrive any receipt and cancel an active lease. | Separate review login, one UUID per command, repeat-safe scheduling and actor audit. The internal conflict handler can still fence an obsolete lease. |
| Medium | Key retirement could leave an earlier candidate displayed as detected. | Serialize candidate decisions against device/key transitions and demote detections for retired keys. Immutable signed receipts survive. |
| Medium | Unbounded retry history lacked an approved retention/deletion procedure. | Explicit retention targets and investigation holds below. Keep deduplication state intact until a tested deletion design exists. |
| Operational | Loopback monitoring depended on individual diagnostic logs. | Receiver status counters, restricted aggregate queue health and existing local Android health measurements. |

## Provision and recover

Use migrations 001–003 in order, with the application fixture loaded before 002. Only use the dedicated disposable database. Authenticate each login with its own random local SCRAM password. Separate operator, receiver, enrollment, worker and reviewer credentials across processes in use. The CI runner owns all fixture roles for verification. The database audit records the login identity; a shared password cannot identify which human used it. Limit access to the designated operator and record custody independently.

Read the four synthetic destination values from the owner's independently verified source. Supply a JSON object with bank_name, account_holder, account_number and branch_code on private standard input to the operator's approve-test-destination command. Never copy those fields from a notification, request, or checkout response. Version 1 uses a domain tag followed by four ordered UTF-8 strings, each preceded by a four-byte big-endian byte length. Case, whitespace and leading zeros are significant. The database derives the same digest from trusted configuration. It also checks the frozen checkout identity when deciding. Existing receipts keep their original destination. Changed configuration, an expired approval or a legacy unversioned binding requires review. The digest is private and is not a password. An exact data comparison cannot establish ownership. The approving human must verify ownership out of band.

After comparing the complete fingerprint on the handset through an independent channel, run issue DESTINATION_UUID FINGERPRINT PRIVATE_HANDOFF_PATH, adding EXISTING_DEVICE_UUID last for rotation. Use a trusted directory accessible only to the operator. The CLI creates the file exclusively with mode 0600. Transfer it privately to the verified handset and remove the handoff after redemption or expiry. Close enrollment credentials when finished. A lost, reset, inaccessible or replaced phone requires immediate revoke DEVICE_UUID, independent owner/destination/fingerprint checks and a new device enrollment. Revoke a device before replacing an expired destination approval. Never reassign old receipts to the replacement. Pre-revocation observations stay available for audit. A newly signed retry under a retired key fails authentication.

The reviewer uses a separate BRIDGE_REVIEW_PASSWORD login for health and redrive RECEIPT_UUID. Redrive preserves an active lease, refuses revoked devices and conflicting receipts, and rechecks eligibility through the normal worker. Unknown IDs have no queue effect. Conflicts are held for investigation. Independent EFT processing has exclusive authority over a verified claim. Each decision describes the time of evaluation. An outstanding historical decision never constitutes current payment confirmation.

## Retention design for disposable development

These are proposed operational review periods, not statutory retention periods. POPIA section 14 governs purpose-limited retention, applicable exceptions and restriction/destruction. Obtain the responsible party's approval for purpose, access requests, legal holds and deletion before handling any real personal information. See the [Protection of Personal Information Act](https://www.justice.gov.za/legislation/acts/2013-004.pdf).

| Data | Review target and responsibility |
|---|---|
| Queued, leased or retryable Room data | Device custodian reviews after 24 hours, escalates at 7 days. Preserve until acknowledged or formally resolved. |
| Acknowledged Room data | Custodian reviews at 30 days. Keep occurrence ID and digest relationship while callbacks can recur. |
| Quarantined or revoked Room entries | Review within 7 days and every 30 days thereafter. Unresolved evidence stays under restricted access. |
| Server evidence, receipts, conflicts and candidate history | Operator reviews closed cases at 90 days. Retain through the active retry, dispute or investigation window. |
| Audit and revoked-device metadata | Security owner reviews at 365 days or immediately upon a hold or incident. Keep retired key/device identifiers while a late submission or redrive remains possible. |
| Nonces | Freshness is checked again at transaction time within five minutes. Review nonce retention after 24 hours; allow clock rollback, rate accounting and incident investigation before any cleanup. |
| Enrollment challenges | Valid for three minutes and usable once. Review closed challenge hashes at 24 hours; preserve issuance, redemption, expiry and revocation audit. |

Deletion is disabled. Android permits indefinite offline retry, so age alone cannot establish a safe deletion date. A future purge must atomically preserve a scoped device ID, evidence ID, body digest, original receipt and conflict state before removing content. Prove late retry, conflict, crash, restore and concurrent redrive behavior first. Resolve holds before deletion, including backups. Never delete a live enrollment or recreate a retired device identity to recover space. Entire disposable fixtures can be destroyed after the exercise with their corresponding keys and isolated endpoints.

## Monitoring and response

The receiver's in-process metrics expose only enrollment failures, combined authentication rejections, throttling, conflicts and storage failures. They reset on restart. The review login can query pending work, oldest age, conflicts and exhausted jobs. Android reports listener access and connectivity locally. There is no hosted alert service. A combined authentication counter cannot distinguish a revoked handset from a bad signature without a restricted operator investigation.

For the local exercise, investigate any storage failure, exhausted job, or conflict immediately. Check identity, clock and challenge custody after five authentication or enrollment failures in five minutes. Review listener access immediately when disabled. Investigate pending work older than 15 minutes while the receiver is available. Preserve unresolved evidence and keep checkout pending. Do not paste notification content, signatures, tokens or banking details into incident logs. Record restricted case identifiers and aggregates only.

Before Step 8 load testing, provision disposable devices, identities and destination approvals. Measure deduplication, scheduling delay, storage pressure, database lock contention and the rate limits. No claim about real bank delivery follows from synthetic throughput.
