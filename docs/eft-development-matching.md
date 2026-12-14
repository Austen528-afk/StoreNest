# Automatic matching of development EFT credits

A PostgreSQL trigger runs when the existing detector records a credit as detected. The matcher reads the authenticated event, looks up the exact case-sensitive Step 2 reference and checks ZAR cents, destination, reference validity, customer ownership, linked order subtotals and pending order states. Each decision records the candidate payment and its order IDs when the reference exists. A multi-store checkout retains one payment and all its order IDs.

## Source account configuration

The receiver's account ID is an opaque source identifier. The Step 2 payment contains a snapshot of bank name, holder, account number and branch code. Before sending test transactions, an operator must independently bind the development provider and account ID to those four exact values in the private table `storenest_private.eft_dev_account_bindings`. Only configure synthetic destinations locally. The migration seeds no bindings. Neither a bank detail in event metadata nor the current storefront account configuration can supply this identity. Use a new alias if the underlying destination changes.

## Decision rules

| Outcome | Meaning |
|---|---|
| matched | A detected, settled development credit uniquely reserved an expected payment. |
| unmatched_reference | No exact reference exists. Amount alone never identifies a checkout. |
| amount_mismatch | Reference and account agree but the currency or cents differ. |
| account_mismatch | Source account lacks a verified binding or the binding differs from the checkout snapshot. |
| not_settled | A pending event arrived without contradictory evidence. |
| reversed | An authenticated reversal was reported for the transaction. |
| duplicate | Another transaction reserved the payment, or the transaction already reserved a different payment. |
| needs_review | Timing, lifecycle, checkout data or evidence history makes an automatic match unsafe. |

A credit must have a bank timestamp at or after checkout creation, before expiration and no later than receipt. Receipt must also precede expiration. Delayed notifications outside this window remain tied to their original reference. No later checkout inherits them. Allocation is conservative under concurrency: the first eligible claim reserves the payment, with separate database uniqueness for payment ID and provider/transaction ID. The account ID is separately verified. Reuse of a provider's transaction ID across accounts is ambiguous.

Each accepted event retains its original decision. A reversal, contradictory transaction facts or inconsistent bank chronology places the transaction on hold. The internal history then reports any earlier match as `needs_review`; the claim remains reserved. An older compatible pending report does not supersede a settlement. A repeated identical delivery preserves the original result. Conflicting signed submissions rejected by the existing receiver with HTTP 409 are recorded separately and put affected transactions on hold. Historical receipts from before this migration lack the complete rejected-conflict history and are conservatively flagged.

## Recovery and investigation

Detection, match decision and claim commit atomically. An unexpected matching failure rolls back the partial decision and claim. Step 5 persists its error and SQLSTATE; its existing retry worker retries the detection and matching transaction. Run that worker as described in [development detection](eft-development-detection.md). Business exceptions such as an expired reference complete with an explicit outcome and can be inspected without retrying.

For authorized internal SQL inspection, grant the non-login role `eft_match_reader` to a dedicated internal login. Use `storenest_private.development_eft_matching_history` for accepted evidence, original decision, current matching outcome, flags, timestamps and linked orders. Use `storenest_private.development_eft_matching_conflicts` for rejected contradictory submissions. Customers and business owners have no access through these interfaces. All results are development evidence. Matching has no financial write path.

Run the full local integration suite with `bash tests/postgres/run-eft-receiver.sh` on a fresh disposable PostgreSQL cluster configured for the Step 4 simulator tests.
