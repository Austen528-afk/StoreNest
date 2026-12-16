# EFTsecure merchant setup

Step 3 is pending written marketplace approval and genuine sandbox access.
Checkout simulations remain isolated. The HQ receiving account stays unverified.

## Questions for Callpay

StoreNest is a South African marketplace collecting customer payments for independent
businesses. Can you approve this model in writing under your agency and beneficial
ownership rules? StoreNest needs its own acquiring account with customers paying
directly to the nominated StoreNest FNB account, without intermediary holdings,
seller subaccounts or splits. StoreNest manages allocations, payouts, commissions,
publisher cashouts and refunds. Please confirm account eligibility, required
registration and verification documents, bank changes and normal clearing times.

Please quote setup, minimum monthly, transaction, settlement and refund fees
including VAT and a R20 example. Is a free sandbox available? Please provide
secure access instructions, current API documentation, separate test credentials
through a secure channel, a read-only verification method, notification authentication,
retry rules and transaction lookup including the receiving account identifier.

## Offline check

Run node server/callpay/merchant-config.cjs in a private test environment.
The command makes no network calls. Exit 0 only indicates fields are present.
It cannot identify real credentials mislabeled as test credentials.

- STORENEST_CALLPAY_MODE defaults to disabled. Only sandbox accepts configuration.
- STORENEST_CALLPAY_ACQUIRING must be own, the intended route.
- STORENEST_CALLPAY_SANDBOX_ACCOUNT_KEY is a non-sensitive internal alias
  starting with sandbox_ for Step 1. Never use bank details.
- STORENEST_CALLPAY_SANDBOX_API_USERNAME and STORENEST_CALLPAY_SANDBOX_API_PASSWORD
  are provisional server-only inputs based on the EFTsecure plugin. Confirm the
  actual API contract before provisioning. Keep credentials out of source,
  browser bundles, chat, logs and production.

Run node --test tests/callpay*.test.cjs with synthetic data. No configuration
authorizes payments. Before integrating, independently verify the provider account
mapping. A successful notification alone does not prove bank settlement.

## References

- https://www.callpay.com/merchant-general-terms/
- https://www.callpay.com/merchant-eftx-terms/
- https://www.callpay.com/eftsecure/
- https://www.callpay.com/onboarding/
- https://github.com/EFTsecure/woocommerce-enterprise
