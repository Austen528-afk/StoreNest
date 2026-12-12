# PayShap merchant API discovery

12 December 2026 • Phase 2, Step 1 • Public documentation review only

**Decision for owner review.** Prioritise a merchant Request to Pay (RTP) API backed by authoritative incoming transaction history. Evaluate Standard Bank's merchant product first, with Stitch as a coverage alternative. No provider qualifies for production or a verified free provider test yet. No receiving bank selected. No credentials, account applications, network transactions or provider tests.

The customer chooses a supported payer bank. The provider routes a request to that customer. The receiving account is a separate merchant configuration. StoreNest requires the first credited settlement account to be its own approved account. A provider's later payment to StoreNest fails this requirement even if both events occur quickly. StoreNest retains all distribution responsibilities.

## Discovery checklist

Checked items indicate completed research. Open items need evidence for a route that meets the direct-credit requirement.

- [x] Investigate official scheme and merchant API access.
- [x] Identify published developer onboarding and merchant registration steps. Product-specific eligibility remains conditional.
- [ ] Verify a free sandbox with synthetic destinations and no live receiving details.
- [ ] Verify customer institutions for the preferred API. Other providers publish different rosters below.
- [ ] Verify configurable receiving account, supported bank restrictions and direct settlement.
- [ ] Verify notification or polling semantics and authoritative credit evidence.
- [x] Document published authentication, endpoints, fields, pricing and gaps.
- [x] Identify a preferred technical route without committing to a provider.

## Step 1 follow-up • 12 December 2026

**Decision.** Keep all four requirements open for the preferred route. Standard Bank remains the first API to examine. Its documented business route would require a receiving-bank decision. Stitch publishes a payer list, but its public test form does not establish PayShap access. Exclude any arrangement where the provider collects first and remits later. No bank or provider has been selected.

### Owner access instructions for later review

These are instructions for the owner if access is authorised later. No forms were submitted and no provider was contacted.

1. Open the [Standard Bank developer portal](https://developer.standardbank.co.za/). Its indexed welcome page describes free portal signup and a separate invitation for testing. Locate **Sign up** and the **Get invited** instructions. A distinct working invitation form URL could not be verified. If no invitation action is available, stop at the [official support page](https://developer.standardbank.co.za/index.php/support). Do not substitute an online banking application.
2. Open [Merchants Payshap 1.0.0](https://developer.standardbank.co.za/product/14443). Look for **Download API Specs (zip)**. Review both API definitions and the test merchant requirements before accepting any plan. The live catalogue returned a TLS handshake error (525) in this review. The indexed catalogue confirms the operations below but does not expose the required response definitions.
3. If access is subsequently approved, the portal FAQ directs the developer to **Apps → Create new app**. Supply an application name and description. Secure the one-time application secret and key in a secret manager. Do not share them in chat or commit them. Sign in to review the Basic Plan and associate only an approved test application. Restricted plans may require administrative review. Stop before any fee, binding commitment or request for real bank details.
4. For the alternative, inspect [Stitch Get Access](https://dashboard.stitch.money/get-access). The published page shows an invite-code option and a test-credential form with name, work email, company name and product choices. No receiving account field was visible in the published text. PayShap Request was absent from those choices. Do not select Pay by Bank, Capitec Pay or another product as a substitute. Submission accepts terms. [Stitch's earlier self-service announcement](https://stitch.money/blog/get-up-and-running-faster-with-stitch-self-serve) describes a free general test tier. Current PayShap inclusion needs separate proof. [Stitch contact](https://stitch.money/contact) is an optional enquiry channel requiring owner approval.

| Sandbox question | Standard Bank | Stitch |
| --- | --- | --- |
| Individual without registered company | No published waiver or eligibility rule found for this product | Company name appears on the form. No confirmation that a registered entity is required or that an individual qualifies |
| No bank or existing merchant account | Known merchant context for proxy operations. Synthetic merchant provisioning unconfirmed | No bank or merchant prerequisite established from the public form. PayShap entitlement unknown |
| Supply destination after testing | No documented deferral procedure | No verified onboarding sequence for PayShap |
| Zero cost and no consultation | Free portal membership. Test invitation, potential plan review and unknown product fees | General self-service test tier advertised. Product-specific price and consultation requirements unconfirmed |

### Receiving and payer banks

[Standard Bank PayShap for Business terms, September 2025](https://www.standardbank.co.za/static_file/South%20Africa/PDF/Business%20Ts%20and%20Cs/2025/PayShap%20for%20Business%20Terms%20and%20Conditions-09-2025.pdf) clauses 1.1, 2, 6, 7 and 9 concern Online Banking for Business. They describe a Standard Bank business transactional account as the linked receiving account. Valid credits normally go there, with delay or suspension possible. A sole proprietor's ability to use a ShapID does not establish eligibility for a personal account. The terms do not prove which rules apply to the separate merchant API, an external receiving bank option or deferred account setup. No Standard Bank merchant RTP payer matrix was established. Ordinary scheme membership and a bank's own payment limits do not demonstrate inbound request compatibility.

[Stitch's PayShap Request FAQ](https://stitch.money/payment-methods/payshap-request) gives the non-exhaustive payer list below. Availability varies. Settlement speed and account ownership are separate questions. No public evidence reviewed establishes that the first credited account is StoreNest's own configurable account, or that Stitch provides a direct settlement contract for any participating bank.

### Evidence required before verification

Clause 7.1 explicitly separates approval from payment and permits a minimum amount. Even a valid approved R59 request cannot establish that R59 arrived. Clause 9.4 concerns visibility in Online Banking for Business. It does not define API response fields.

| Evidence | Standard Bank merchant catalogue | Stitch PayShap material |
| --- | --- | --- |
| Incoming ID and order reference | Request ID and merchant number appear in paths. Posted financial ID and exact reference mapping unverified | Neither financial ID nor reference mapping verified |
| Actual amount, currency and receiving destination | No verified gross credit amount, currency or destination binding in the public operation list | Payer inputs and instant settlement claim give no authenticated receiving account or credited amount and currency |
| Finality and transaction timestamp | No verified posted status, effective time or offset | Real-time confirmation advertised. Exact status semantics and credit time fields unverified |
| History, polling and notifications | Request detail and history can be read. Merchant transaction history is a candidate lookup. No proven credit polling contract, pagination or signed callback | Customer app notification documented. Merchant webhook authentication, history and status query unverified. [API docs](https://docs.stitch.money/) could not be retrieved |
| Reversals and corrections | Request cancellation and mistaken-payment recovery are distinct from a linked correction feed. No event schema verified | Original-credit linkage, correction history and event ordering unverified |

**StoreNest decision rule.** Require an additional authenticated credit lookup under the evidence currently available. A documented authoritative credit event containing all required fields could also qualify after review. Do not assume the history operation supplies them. Match by stable identifiers, approved destination, exact reference, gross ZAR cents, incoming direction, rail, finality and time. If the source cannot supply that proof, retain pending or review status with no handoff or fulfilment. Keep correction monitoring independent of checkout expiry.

**Outstanding evidence for the owner.** Obtain a product-specific zero-cost invitation policy, a dated eligible payer matrix, a written first-credit and account-change policy, and redacted transaction, retry and correction examples with authentication and status definitions. An official specification archive without credentials would allow further inspection without registration.

## Scheme access

[PayInc's disclosure, page 7](https://www.bankservafrica.com/api/public/v2/filehandler/image/68b0d07ae6783c00010849f6#page=7) identifies its role as clearing system operator for rapid payments. [SARB's transition material](https://www.resbank.co.za/en/home/what-we-do/payments-and-settlements/psmb) describes the institutional arrangements. No public universal PayShap merchant credential, merchant sandbox or direct scheme checkout endpoint was established. A merchant can investigate a bank's merchant product or a provider offering PayShap Request. Scheme participation alone does not establish support for a particular checkout.

Before contracting, verify the exact contracting entity, sponsor and permitted activities using [SARB registers and guidance](https://www.resbank.co.za/en/home/what-we-do/payments-and-settlements/regulation). The supplier pages below establish product claims only. No provider authorisation or marketplace clearance is inferred. Determine who is the seller, who owns the funds on credit and who owes the merchant. Obtain appropriate review of third-party collection, onward settlement, privacy and any registration obligations before real use.

## First technical candidate — Standard Bank

The indexed official [Merchants Payshap 1.0.0 catalogue](https://developer.standardbank.co.za/product/14443) lists the following REST operations. The portal's published catalogue was available through its indexed text. The API specification archive and authenticated console were not inspected. These are relative catalogue paths under distinct products. No base URL, header format or response schema is inferred.

| API | Documented operations | What remains unknown |
| --- | --- | --- |
| Merchant Request to Pay 1.0.0 | `GET /token`, `POST /proxy`, `POST /account`, `GET /{rtpId}`, `GET /{rtpId}/history`, `GET /list`, `DELETE /{rtpId}`, `GET /reasons` | Request tracking is documented. The request ID and approval state alone cannot identify a posted credit. |
| Merchant Proxy Management 1.0.0 | `GET /token`, `GET /merchants`, `GET /proxies/{merchantNumber}`, `POST /transactions`, `GET /qr-codes` | Merchant history is the candidate source. Confirm retrieval semantics, original reference, destination, financial ID, effective time, finality and correction linkage. |

**Access.** The [developer portal](https://developer.standardbank.co.za/) describes invitation to the test environment, app registration, subscription and later promotion. The [support guide](https://developer.standardbank.co.za/support) explains testing with app credentials when required. RTP requires an authenticated merchant. Proxy management assumes a merchant the bank knows. The token route alone proves neither OAuth nor a particular signing scheme. Confirm token issuance, scope, audience, rotation, callback authentication and revocation from the specification.

**Commercial and banking constraints.** The Basic Plan lists 100 calls per minute. This is a rate limit. No free entitlement, per-payment quote, guaranteed invitation, test merchant provision, specific payer list, bank account prerequisite or external settlement bank support was established. Requesting payment by account identifies the payer route. It does not grant receiving bank choice. If a real account is required before testing, pause and return to the owner.

## Other merchant routes

| Route | Customer bank evidence | Access, cost and settlement decision |
| --- | --- | --- |
| [Stitch PayShap Request](https://stitch.money/payment-methods/payshap-request) | Lists FNB, Standard Bank, Nedbank, Capitec, TymeBank, Discovery Bank and Investec, subject to availability. | Business enquiry. Advertises instant settlement and real-time confirmation. Confirm who receives the first credit, bank portability, onboarding documents, pricing, test credentials and PayShap-specific API contract. Alternate candidate only. |
| [Peach Payments](https://developer.peachpayments.com/docs/pp-payment-methods) | Absa, Discovery Bank and FNB up to R3,000 each, GoTyme Bank R5,000, Nedbank R50,000. Its table excludes African Bank, Capitec, Investec and Standard Bank. | [PayShap terms](https://www.peachpayments.com/hubfs/PayShap.pdf) default to Peach receiving funds first unless otherwise agreed. Exclude that model. [SME guide](https://support.peachpayments.com/support/solutions/articles/47001285345-payshap-guide) lists R1.50 + R1.50, enterprise volume pricing. Confirm processing versus acceptance charges, taxes and applicability before contracting. |
| [Ozow PayShap Request](https://ozow.com/our-products/instant-payments-with-payshap-request) | Phone or account initiation. Exact eligible payer list for StoreNest unverified. | Sales route. [Pricing](https://ozow.com/pricing) lists 1.5% with R1 minimum. [Settlement guide](https://hub.ozow.com/payment-methods/settlements-and-float/settlements/) describes Ozow receiving funds before merchant settlement. Exclude absent a documented direct arrangement. Existing Ozow integration untouched. |

For Stitch and Ozow, no PayShap-specific zero-cost test entitlement, bank-free signup, signed credit callback schema, history and reversal interface or direct-to-StoreNest account binding was validated. No generic checkout endpoint is assumed to provide these guarantees.

### Documented simulator benchmark — Peach

[Dashboard signup](https://developer.peachpayments.com/docs/dashboard-sandbox) provides sandbox access before live risk approval. [PayShap test instructions](https://developer.peachpayments.com/docs/reference-test-and-go-live) use simulated customer data and `customParameters[enableTestMode]` set to the string `true` for Payments API. The simulator bypasses verification. Fake funds do not prove access is free or signup requires no bank details.

- [Payment](https://developer.peachpayments.com/reference/payment) uses `POST https://testapi-v2.peachpayments.com/payments`. [Authentication and flow](https://developer.peachpayments.com/docs/payments-api-flows) use server-side authentication.userId, password and entityId in the authentication object. Use the provider's specific schema for each operation. Redact credentials, query strings and customer data from logs.
- Documented inputs include merchantTransactionId, amount, currency, virtualAccount.bank, virtualAccount.type, virtualAccount.accountId and shopperResultUrl. The virtual account fields identify the customer. Requested amount and redirect cannot prove receipt.
- [GET /payments/{uniqueId}](https://developer.peachpayments.com/reference/get_payments-uniqueid) retrieves provider transaction status. [GET /payments](https://developer.peachpayments.com/reference/transaction_status) by merchantTransactionId accepts an 8–16 character alphanumeric merchant reference and may return several results. Limit polling to two status requests per minute per transaction. Use webhooks and authoritative lookup. Even a successful credit to Peach does not confirm StoreNest's bank balance.

## Credit verification requirements

| Capability | What the evidence permits | Gate for automatic verification |
| --- | --- | --- |
| Unique reference and initiation | Standard Bank RTP by proxy/account, Peach merchant reference | Generate a unique reference server-side. Verify exact returned reference or a documented immutable mapping to one active order. |
| Incoming transaction ID | Request and provider IDs exist | Require a stable posted financial ID scoped to source and receiving account, distinct from request and delivery IDs. |
| Credited amount and destination | Initiation fields alone insufficient | Require exact gross ZAR cents, incoming PayShap rail and versioned approved receiving account. No inferred deductions. |
| Confirmation and timestamps | Approval, pending, redirect and notification are insufficient | Authenticate the source and require documented final credit semantics, effective time including zone and source time. |
| Notifications, polling and history | Standard Bank request and merchant history listed. Peach has webhooks and status queries. | Validate signature or authoritative re-query, retention, cursor, pagination and gap recovery. A status lookup alone cannot discover missing credits. |
| Duplicate protection | No end-to-end exactly-once guarantee established | Retain Phase 1 deduplication. Replay returns the original receipt. Conflicting payloads or two credits for one order go to review. |
| Reversals and corrections | RTP cancellation and merchant refunds are distinct from bank reversals | Require original credit linkage, event ID, ordering and effective time. Hold affected orders and preserve evidence. |

### Late binding and owner review

1. Continue isolated design and fixtures without real bank information. Use an opaque synthetic destination and version, with no route to live funds. No new adapter was implemented.
2. Before provider testing, obtain the actual product specification, supported banks, cost confirmation, test merchant identity and synthetic receiving fixture. Ask whether commercial registration, specific bank relationship, account proof or fees precede test access.
3. Before live use, independently approve the real account, marketplace terms, direct first credit and all evidence gates. Store a server-only mapping of environment, provider, merchant identity, approved destination ID and version to a protected account reference. Keep credentials in a separate secret store. Never accept destination overrides from checkout. Pin each attempt to its version and retain prior versions for reconciliation.
4. Reject unknown accounts, environment mismatches and missing evidence. Keep verification, suspense posting, accounting acknowledgement and final paid authority separate. Leave all live controls disabled.

**Stop here.** Owner review precedes any Step 2 signup, credentials, integration or testing.
