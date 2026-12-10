# Synthetic EFT credits · local development

The simulator is a Node CLI. It sends signed development credits to the existing loopback receiver and reads back the original authenticated body from the private development audit table. A verified result means StoreNest received synthetic data. Customer orders, balances and payment status are outside this tool.

## Setup

1. Start the local receiver and PostgREST using [the Step 3 instructions](eft-development-receiver.md). The receiver listens on 127.0.0.1 port 54332. Use Step 2 references from synthetic checkouts in the same disposable database.
2. In a separate terminal set `NODE_ENV=development` and `EFT_DEV_SIMULATOR=enabled`. Set `EFT_DEV_PROVIDER`, `EFT_DEV_ACCOUNT` and `EFT_DEV_SIGNING_KEY` to the receiver's development values using your local secret environment. The simulator does not need its ingestion JWT.
3. Put Node and psql on PATH. Set `PGHOST=127.0.0.1`, `PGPORT`, `PGDATABASE` and `PGUSER` for a local audit reader. Supply its local password via `PGPASSWORD` if needed. Give that role schema usage, SELECT access and a SELECT RLS policy for the development event table. It needs no write privileges. The test suite provisions an example reader in its disposable database. The simulator forces read-only SQL connections.

## Prepare, send and retry

Prepare a file once, then send it. Replace the example reference with the synthetic checkout's saved reference. An amount of 3500 means R35.00.

```sh
node tools/eft/simulator.cjs prepare /tmp/kota-credit.json correct SN0123456789ABCD 3500
node tools/eft/simulator.cjs send /tmp/kota-credit.json
```

Preparation creates a private file exclusively and refuses to overwrite an existing plan. Keep it outside the repository. The file contains the scenario inputs, creation time and random run identifier. Each send reconstructs identical event contents and signs them with a fresh delivery timestamp. A new plan represents a new run. To retry a timeout, unavailable receiver, or unverified result, send the **same file**. A run can resume after partial delivery, including concurrent and lifecycle scenarios.

HTTP 201 with a matching audit row reports `stored`. HTTP 200 with the same row reports `duplicate`. The invalid-signature scenario succeeds as a rejection test only on HTTP 401 with no stored row. Unexpected responses and failed audit checks produce a nonzero exit status.

| Scenario argument | Events sent |
|---|---|
| correct, settled | One settled credit using the supplied reference and cents |
| wrong-reference | One credit with a different synthetic reference |
| wrong-amount | One credit differing by one cent |
| duplicate | One event delivered twice |
| same-amount | Two concurrent credits for distinct references at the same amount. Pass the second reference after the cents argument. |
| concurrent | Four independent credits delivered concurrently |
| pending, reversed | One credit with the named status |
| lifecycle | Pending, settled and reversed for one transaction, with a new event ID for each status |
| invalid-signature | One delivery signed with a different ephemeral key |
| delayed | One event dated an hour before plan creation, signed at delivery time |

All events carry `metadata.synthetic=true`. The two mismatch scenarios are accepted as incoming evidence and remain unprocessed. The simulator performs no payment matching.

## Tests

Run `node --test tests/*.test.cjs payments/*.test.cjs` from the repository root. For the complete flow, point the PostgreSQL environment at a **fresh disposable cluster**, with PostgreSQL 16 and PostgREST on PATH, then run `bash tests/postgres/run-eft-receiver.sh`. The suite owns local ports 54331 and 54332 for its duration. It prepares verified test checkouts, starts the real services, invokes the simulator CLI, and checks the audit rows and financial snapshots. It also retries a saved plan after an actual HTTP 503.
