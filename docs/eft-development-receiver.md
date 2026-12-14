# Step 3 · development transaction receiver

`POST /api/eft/webhook` accepts development credit events from one explicitly configured source for one receiving account. All stored evidence is labelled `development` with processing state `received`. Even a reported settlement status of `settled` leaves financial records untouched.

## Local configuration

Use a disposable local database with the Step 2 schema and the roles used by local Supabase/PostgREST. Apply `20261210130000_development_eft_events.sql` locally. Run PostgREST on loopback port 54331 with the public schema exposed and its normal JWT verification enabled. Its authenticator must be able to assume `eft_dev_ingestor`. Give only the receiver the short-lived JWT for that role.

Start `node server/eft/local.cjs` with the following server-side variables. It binds to `127.0.0.1:54332`. The shared Vercel API router is also wired to the receiver, which is disabled in hosted environments.

| Variable | Value |
|---|---|
| NODE_ENV | development |
| EFT_DEV_RECEIVER | enabled |
| EFT_DEV_PROVIDER | Trusted development source ID |
| EFT_DEV_ACCOUNT | Approved development account ID |
| EFT_DEV_SIGNING_KEY | 32 random bytes encoded as lowercase hex, shared only with the development source |
| EFT_DEV_INGEST_TOKEN | Local PostgREST JWT scoped to eft_dev_ingestor |

## Event contract

Send UTF-8 JSON, at most 16 KiB. Required fields are `provider`, `event_id`, `transaction_id`, `account_id`, `direction` (credit), `reference`, `amount_cents` (positive safe integer), `currency` (ZAR), `event_time` (UTC ISO timestamp including three fractional-second digits), `status` (pending, settled or reversed), and `metadata` (JSON object). Source/account/identifier strings use 1–64 ASCII letters, digits, dots, underscores or hyphens and start with an alphanumeric. A reference is 1–35 ASCII characters, begins with a letter or digit and may also contain spaces, dots, slashes, underscores or hyphens.

Use headers `X-EFT-Source`, `X-EFT-Timestamp` (Unix seconds) and `X-EFT-Signature` (lowercase hex HMAC-SHA256). Sign the UTF-8 prefix `eft-dev-v1\n<SOURCE>\n<TIMESTAMP>\n` followed by the exact request bytes, using the decoded signing key. Timestamps have a five-minute tolerance. The receiver checks freshness after reading the complete body. Field names must be unique within each JSON object. Encode cents as an integer using decimal digits. Re-sign retries after that window using the original event ID and contents.

A new event returns 201. A retry with the same source, ID and equivalent JSON returns 200. Conflicting reuse of an event ID, or a second ID for the same account, external transaction and settlement status, returns 409. A new settlement status for the same transaction requires a new event ID. A storage failure returns 503 and permits retry. Validation, authentication and size failures return 4xx.

The private event table retains the authenticated body (including metadata), signature, signed timestamp, bank event timestamp and database receipt timestamp. The RPC writes only that table. Customers cannot execute it or access the table directly.

## Local tests

Run `node --test tests/*.test.cjs payments/*.test.cjs`. For the HTTP-to-database test, point PGHOST (127.0.0.1), PGPORT and PGDATABASE to an empty disposable PostgreSQL cluster, put psql and postgrest on PATH, and run `bash tests/postgres/run-eft-receiver.sh`. This suite creates synthetic roles and Step 2 checkout fixtures, starts local PostgREST and submits signed requests to the API router. It checks concurrent deliveries and compares the complete order and expected-payment records before and after ingestion.
