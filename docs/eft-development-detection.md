# Development EFT detection

An authenticated credit submitted to the existing receiver creates an audit receipt. A PostgreSQL AFTER INSERT trigger identifies that receipt by provider and event ID and records its detection outcome in the same transaction. A successful HTTP response can therefore mean the receipt is durable while detection awaits retry. The receiver response and simulator audit contract are unchanged.

The detector recognizes pending, settled and reversed credit reports. Each report retains its own external transaction ID, account, reference, amount, event time and bank-reported status. Group by provider, receiving account and external transaction ID to inspect a transaction's history. Use event time for reported chronology and receipt time for arrival order. There is no mutable latest-status field and no assumption that events arrive in order.

| Detection state | Meaning |
|---|---|
| received | Initial state before classification. The separate audit receipt permanently records receipt time. |
| detected | A development credit report has been recognized, including a reported reversal. |
| ignored | Reserved for an ineligible receipt. The current receiver rejects non-credit input before storage. |
| error | Classification failed. The row holds a SQLSTATE and next retry time. |

The migration processes previously authenticated development receipts once. Replays do not insert another receipt or rerun an already completed detection. Only detection-side state changes. All outcomes remain labelled as development evidence.

## Local operation

Apply the migration in the isolated development database after the Step 3 receiver migration. Start the existing receiver and PostgREST as documented in [the receiver setup](eft-development-receiver.md). First attempts run inside PostgreSQL without a worker.

Run one or more copies of the following command as a supervised local service alongside the receiver for automatic recovery. Use a dedicated database login with membership in the non-login role `eft_detection_worker`. Set NODE_ENV to development and supply PGHOST=127.0.0.1, PGPORT, PGDATABASE, PGUSER and, if required, PGPASSWORD. The worker requires psql on PATH.

```sh
node server/eft/retry-detections.cjs
```

The worker checks the indexed error queue every second when idle. A batch locks at most 32 due jobs with SKIP LOCKED. Repeated failures are retained with increasing delays capped at 60 seconds. Workers can restart independently of the HTTP process. Due work survives worker or database downtime and resumes when a worker reconnects. If the database cannot durably record either success or failure, the ingestion transaction rolls back and the existing receiver returns a retryable storage failure.

## Internal inspection

Grant `eft_detection_reader` only to an internal database login. Read the private view directly over SQL. The role has no direct access to raw signatures or payloads through this view. Customer, owner and ingestion identities receive no inspection permission. There is no new HTTP endpoint.

```sql
select provider, account_id, transaction_id, event_id, reference, amount_cents,
       currency, settlement_status, event_time, detection_state, received_at,
       completed_at, attempts, retry_at, error_sqlstate, evidence_type
from storenest_private.development_eft_detection_history
order by received_at desc;
```

Run `bash tests/postgres/run-eft-receiver.sh` against a fresh disposable local PostgreSQL cluster with psql and PostgREST on PATH. This suite uses the actual simulator CLI, local HTTP receiver and database. It measures receipt of HTTP request headers at the local Node server through database classification completion, using clocks on the same host. The measurement excludes the time taken for an external source to report a bank event, and the two-second target applies to healthy first attempts.
