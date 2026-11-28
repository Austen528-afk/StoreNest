# StoreNest card financial ledger correction

Branch: `feat/paystack-card-payments`

Base: `af6b823af395331854a9e27a73c6bc4d879b8d4c`

## Findings

- A completed Pay on Collection order only created a StoreNest fee obligation when the business had a publisher referral. Referral attribution incorrectly controlled the 5% platform fee. The corrected operation records the 5% obligation for every eligible completed cash order and creates publisher compensation only for referred businesses.
- Card orders already have per-business order rows and a server-side order price validation trigger. The existing PIN operation consumes the PIN and completes the order. Card checkout has no live provider payment path.
- The existing card commission trigger could recognize a fee and publisher commission from order completion/payment status without provider capture or payout evidence. The staged migration replaces that trigger; captured status alone does not collect a platform fee or earn publisher commission.
- Production was inspected read-only. The previously identified set of 17 non-referred completed cash orders remains a preview only; this work does not add obligations to those historical rows.

## Prepared operations

The staged migration adds a server-only card ledger with separate authorization, reservation, exchange confirmation, capture, settlement, release, failure, refund and dispute states. Capture eligibility requires a completed card order and the consumed collection PIN row. A unique capture row prevents duplicate requests; an uncertain network result is persisted separately and cannot automatically retry.

Outstanding fees are reserved while locking the business and fee-obligation rows. Reservations cannot exceed the remaining balance or reduce the business's proceeds below zero after the current 5% commission. They become collected only in the same transaction that records verified settlement evidence. Publisher amounts continue to use the existing 15% compensation rate, applied only to collected StoreNest commission, never the customer price adjustment or processing charge.

The settlement ledger records gross shares, net payout evidence, provider-reported costs and any unallocated difference. Cost allocation and customer pricing remain explicitly unresolved. Payment capture, order completion, fee recognition and bank settlement are separate records.

## Pricing and Paystack gates

No pricing policy has been approved. Payment initialization remains blocked unless a future explicit policy confirmation supplies a reference and assigns the Paystack fee to StoreNest's account, with a separate positive customer adjustment. This keeps provider costs outside StoreNest's 5% commission while preventing a customer charge from being assumed or activated now.

The test client accepts only Paystack test-mode secrets, the feature branch, and non-production execution. No test or live credentials were found in the local process environment. No provider request was sent.

## Historical reconciliation

`supabase/reconciliation/20261128_nonreferred_pay_on_collection_fee_preview.sql` is read-only. It identifies the previously inspected 17 orders and exposes the proposed five-percent obligation values for review. A later controlled reconciliation must check each order's existing state, collection evidence, prior fee ledger rows and any dispute before a separately authorized write. It must not infer that these historical debts have already been collected.

## Migration drift

The production migration ledger contained 59 versions. Before this work the branch had 46 migration sources, 18 exact version matches, 24 same-description sources with a version mismatch, 17 production versions without a branch source, and four local-only sources. The 24 same-description branch files were renamed to the corresponding production ledger versions without changing their SQL contents. This is a local branch correction only.

The remaining local-only sources are `brand_images`, `checkout_fashion_color_size_prices`, `publisher_card_commission_flow`, and this new staged migration. The 17 production-only versions still need their source SQL recovered and reviewed before any future schema push. This branch work did not apply a migration or write production data.

## Paystack investigation

Paystack's South African Card Preauthorization supports an optional dynamic split, per-reference capture and release, and a five-day default hold with a maximum of seven days. It must be enabled by Paystack after a registered South African business completes go-live. Expiry is configured as release; it must never capture automatically. Current published standard costs are R1.00 excluding VAT for reservation, plus 2.9% + R1.00 for local-card capture or 3.1% + R1.00 for international-card capture. Account-specific pricing and lawful customer price presentation remain to be confirmed with Paystack.

Each StoreNest business has a separate order and payment reference. A flat dynamic split can therefore route the business share to one verified subaccount and retain StoreNest's commission/recovery allocation in StoreNest's Paystack account. Capture is requested only after the PIN-confirmed exchange. Automatic South African settlement is typically T+2 working days; the first subaccount payout may wait for subaccount verification. Manual payouts are not selected for this design because they do not provide the required PIN-gated capture and add a separate payout workflow.

Paystack lists marketplaces as a business type that must be onboarded as a Registered Business. Its South African compliance list calls for a corporate bank confirmation letter under six months old, a CIPC registration certificate and enterprise number, and information about at least one director. Paystack must also confirm marketplace approval and enable preauthorization. South African payment-services classification and any StoreNest obligations need written confirmation from Paystack and qualified local advice before live operation.

## Isolated verification

GitHub Actions provisions a temporary synthetic PostgreSQL 16 service and tests the existing PIN and Pay on Collection functions with synthetic data. No Supabase branch or paid service is created. Node tests cover preauthorization gates, payment state transitions, verified capture orchestration, duplicate webhooks, amount validation, recovery caps, split reconciliation, publisher eligibility, release and dispute states.

Run locally where PostgreSQL client access is available:

```sh
tests/postgres/run-financial-postgres-tests.sh
```

## Remaining blockers

1. Recover and review the 17 production-only migration source files; do not push schema changes while this source drift remains unresolved.
2. Get Paystack confirmation that StoreNest's Registered Business marketplace account is eligible, preauthorization and marketplace splits are enabled, and account-specific reservation/capture costs are confirmed.
3. Agree a lawful customer pricing presentation for provider cost recovery; keep the configuration unresolved until then.
4. Supply test-mode API and webhook credentials through the deployment secret manager after account setup; no credentials are stored in this repository.
5. Complete provider schema mapping for verified capture and each split settlement, then run the isolated PostgreSQL workflow before considering any production migration.
