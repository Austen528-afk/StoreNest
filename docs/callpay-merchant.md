# EFTsecure merchant setup

Step 3 is pending written marketplace approval and genuine sandbox access.
Checkout simulations remain isolated. The HQ receiving account stays unverified.

## Self-service access review

The published onboarding form is a merchant application. It asks for business,
director and bank details, at least five uploads and applicant and witness signatures.
The registration number field appears optional, which does not establish eligibility.
No instant test account or public sandbox credential generator was verified.
Do not submit personal data, sign or accept terms as part of an offline test.

The public [EFTsecure plugin client](https://github.com/EFTsecure/woocommerce-enterprise/blob/HEAD/includes/class-wc-callpay-api.php)
uses HTTP Basic credentials and a GET transaction lookup. Its service host has
no verified sandbox designation. The StoreNest lookup helper takes a trusted
injected transport and a test transaction ID. It has no host, network default,
public route or checkout connection. Tests supply an in-memory transport.
A 200 result remains unverified. Never log the request or authorization header.

Before adding a real transport, establish the approved HTTPS sandbox origin,
separate test credentials, known test transaction and authoritative response schema.
Pin the origin, disable redirects, honor the timeout and independently check
merchant, environment and receiving account identity. Confirm notification
authentication and replay handling separately. Keep live credentials out of previews.

## Outstanding merchant decisions

- Confirm eligibility to collect for independent sellers under the agency restrictions.
- Confirm own acquiring directly to the nominated StoreNest FNB account, clearing
  time and account changes. Exclude wallets, intermediary holding, subaccounts
  and splits. StoreNest must control payouts, refunds, commissions and cashouts.
- Verify all applicable fees including VAT, monthly minimums, setup and the cost
  of a R20 payment. No sandbox pricing or free entitlement has been verified.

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
