# StoreNest PayShap owner checkout

Phase 1 core remains 51/51. UI engineering is 7/8. Keep the draft open until owner verification. No banking, real orders, fees, payouts or fulfilment.

- [x] Connect the shared PayShap selector in a protected test environment.
- [x] Display a dedicated PayShap checkout.
- [x] Display the server amount and unique reference.
- [x] Provide simulated incoming payment controls.
- [x] Connect to the existing transaction detection engine.
- [x] Display automatic verification and rejection states.
- [x] Verify desktop and mobile browser layouts.
- [ ] Deploy privately at verified zero additional cost and obtain owner acceptance.

## Run locally

Extract the branch archive to a private directory on Windows x64 or Linux x64. Use Node.js 24 with npm in a normal user account and a clean local terminal. Leave database, cloud and payment credentials unset. Windows users can run Start-StoreNest.cmd inside acceptance/payshap. The equivalent commands from the repository root are

```sh
cd acceptance/payshap
npm ci --include=optional --no-audit --no-fund
node local.cjs
```

Installation downloads pinned npm dependencies, including the PostgreSQL binaries. Do not run as administrator or root. Open http://127.0.0.1:3000 on this computer. Paste the random access code from the terminal into the sign-in form. Never share it or forward the port. Press Enter at the terminal when finished to discard the database. Restart for a fresh code. Each session lasts 45 minutes, each reference five minutes.

## Owner test

1. Use the preloaded DINOS meal and a fictional display name. Choose PayShap. The display name stays on this page. A random session identity owns the order. Check R59.00, copy the reference, go back and open PayShap again. The reference and details should remain unchanged.
2. Send the correct amount. Watch for automatic verification followed by the accounting acknowledgement. No refresh is needed. The authenticated delivery can move to verification between polls.
3. Reset before each new case. Underpayment, overpayment, incorrect reference and failed transaction must show review with zero confirmations. Send twice must show two deliveries and one confirmation. Delay waits 5.5 seconds before delivery.
4. Cancel a pending payment. Reset and leave another open for five minutes to verify expiry. Report device, result and any unexpected state. Do not send real money.

## Isolation and evidence

The dedicated host serves the shared selector behind an owner session. The PayShap handler is installed only on that instance. The basket is a single synthetic fixture, separate from the public storefront. POSTs require the configured origin, a custom header and JSON. The server accepts scenario choices and checks the session's active attempt. It computes the order from disposable inventory and serializes mutations per session. A reset creates a new order and retains prior evidence until shutdown.

The existing test provider signs a credit and sends it to the loopback receiver. Detector workers discover durable inbox entries and wait 1.8 seconds for inspection before normal matching. The default worker delay remains zero. Status polls read the attempt, decision, matching order confirmation, suspense receipt, handoff and isolated accounting acknowledgement. A verified receipt does not set financially paid. The browser cannot submit a price, destination, signing key or decision.

Use a standalone disposable VM only after confirming team-level no-charge eligibility. No linked project secrets, production database, persistent volume, automatic renewal or public controls. The host accepts loopback or a configured HTTPS vercel.run origin with a server-side owner code digest. Existing environment guards remain mandatory. Normal branch deployment is disabled. No hosted session has been started. No Windows execution or physical owner sign-off has been recorded.

## Reproduce browser tests

On Linux x64 with Playwright and Chromium installed, from repository root after npm ci in the acceptance directory, run

```sh
export NODE_ENV=test
export NODE_PATH="$PWD/acceptance/payshap/node_modules${NODE_PATH:+:$NODE_PATH}"
export PG_BIN="$PWD/acceptance/payshap/node_modules/@embedded-postgres/linux-x64/native/bin"
for width in 1440 1024 390 320; do
  node acceptance/payshap/test.cjs "$width" || exit 1
done
```

Each width exercises authentication, tampering, back navigation, clipboard, all seven scenarios, cancellation, expiry and logout. Screenshots go to evidence/ui. Automated tests used a 12-second expiry. Phase 1 suites, payment selector, Ozow, Paystack and collection price checks were exercised separately. EFT browser and unit suites ran on the dedicated EFT branch at 69946bc831a42efb8d1305b3f5bfc03f3acece3d.
