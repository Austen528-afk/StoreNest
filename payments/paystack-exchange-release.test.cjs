"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");

const exchange = require("./paystack-exchange-release.cjs");
const { createPaystackTestClient } = require("../server/paystack/client.cjs");

test("new Paystack references fit the 30-character limit and use allowed characters", () => {
  for (const byte of [0x00, 0xfb, 0xff]) {
    const reference = exchange.generatePaymentReference(size => Buffer.alloc(size, byte));
    assert.ok(reference.length <= 30);
    assert.match(reference, /^sn-pre-[A-Za-z0-9.-]{22}$/);
  }
});

test("independent payment attempts generate distinct references", () => {
  const references = Array.from({ length: 1000 }, () => exchange.generatePaymentReference());
  assert.equal(new Set(references).size, references.length);
});

function orderAllocation(overrides = {}) {
  return exchange.quoteOrderAllocation({
    businessId: "business-1",
    subtotalCents: 10000,
    reservedOutstandingFeeCents: 0,
    subaccountCode: "ACCT_BusinessOne01",
    subaccountVerified: true,
    ...overrides,
  });
}

const captureTestTime = Date.parse("2026-11-28T12:00:00.000Z");

function captureSnapshot(overrides = {}) {
  return {
    paymentMethod: "card",
    orderStatus: "completed",
    collectionPinConsumedAt: "2026-11-28T10:00:00.000Z",
    paymentState: "funds_reserved",
    captureAttemptExists: false,
    authorizationExpiresAt: "2026-12-01T10:00:00.000Z",
    reservedAmountCents: 10564,
    captureAmountCents: 10564,
    customerPaymentAmountCents: 10564,
    customerPriceAdjustmentCents: 564,
    validatedOrderSubtotalCents: 10000,
    reference: "sn-pre-test-order-001",
    ...overrides,
  };
}

function captureWebhook() {
  return {
    event: "preauthorization.capture.success",
    data: {
      id: 745,
      status: "captured",
      reference: "sn-pre-test-order-001",
      amount: 10564,
      captured_amount: 10564,
      currency: "ZAR",
      transaction_id: "900123",
    },
  };
}

function syntheticPricingConfiguration(overrides = {}) {
  return {
    status: "confirmed",
    approvalReference: "synthetic-test-pricing-fixture",
    customerPaymentAmountCents: 10000,
    providerFeeBearer: "account",
    ...overrides,
  };
}

function atomicCaptureClaim(overrides = {}) {
  return {
    decision: "claimed",
    captureAttemptId: "capture-attempt-1",
    paymentAttemptId: "payment-attempt-1",
    reference: "sn-pre-test-order-001",
    amountCents: 10564,
    authorizationExpiresAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

test("R100 fee allocation keeps provider pricing unresolved and estimates provider VAT separately", () => {
  const allocation = orderAllocation();
  const providerCost = exchange.estimatePreauthorizationCost({ amountCents: 10000 });

  assert.equal(allocation.customerPaymentAmountCents, null);
  assert.equal(allocation.customerPricingStatus, "unresolved");
  assert.equal(allocation.currentCommissionCents, 500);
  assert.equal(allocation.businessSettlementCents, 9500);
  assert.equal(allocation.platformAllocationCents, 500);
  assert.equal(providerCost.providerFeesExcludingVatCents, 490);
  assert.equal(providerCost.providerVatCents, 74);
  assert.equal(providerCost.estimatedProviderCostCents, 564);
  assert.ok(providerCost.estimatedProviderCostCents > allocation.currentCommissionCents);
});

test("R200 card order recovers a R5 reserved debt without excessive business deduction", () => {
  const allocation = orderAllocation({ subtotalCents: 20000, reservedOutstandingFeeCents: 500 });
  assert.equal(allocation.currentCommissionCents, 1000);
  assert.equal(allocation.recoveredOutstandingFeeCents, 500);
  assert.equal(allocation.businessSettlementCents, 18500);
  assert.equal(allocation.platformAllocationCents, 1500);
  assert.equal(allocation.remainingOutstandingFeeCents, 0);
});

test("outstanding fee recovery cannot exceed available net earnings", () => {
  const allocation = orderAllocation({ subtotalCents: 100, reservedOutstandingFeeCents: 10000 });
  assert.equal(allocation.currentCommissionCents, 5);
  assert.equal(allocation.recoveredOutstandingFeeCents, 95);
  assert.equal(allocation.businessSettlementCents, 0);
  assert.equal(allocation.remainingOutstandingFeeCents, 9905);
});

test("each business order receives its own verified subaccount and flat split only with explicit pricing configuration", () => {
  const first = orderAllocation({ businessId: "business-A", subaccountCode: "ACCT_BusinessA01" });
  const second = orderAllocation({ businessId: "business-B", subaccountCode: "ACCT_BusinessB01" });
  const firstRequest = exchange.buildPreauthorizationRequest({
    customerEmail: "customer@example.com",
    orderId: "order-A",
    allocation: first,
    pricingConfiguration: syntheticPricingConfiguration(),
    reference: "sn-pre-order-A-0001",
  });
  const secondRequest = exchange.buildPreauthorizationRequest({
    customerEmail: "customer@example.com",
    orderId: "order-B",
    allocation: second,
    pricingConfiguration: syntheticPricingConfiguration({ approvalReference: "synthetic-test-pricing-fixture-2" }),
    reference: "sn-pre-order-B-0001",
  });

  assert.notEqual(firstRequest.reference, secondRequest.reference);
  assert.equal(firstRequest.amount, 10000);
  assert.equal(firstRequest.expire_action, "release");
  assert.equal(firstRequest.expire_after_days, 5);
  assert.equal(firstRequest.split.type, "flat");
  assert.equal(firstRequest.split.bearer_type, "account");
  assert.equal(firstRequest.split.subaccounts.length, 1);
  assert.equal(firstRequest.split.subaccounts[0].share, 9500);
  assert.equal(firstRequest.split.subaccounts[0].subaccount, "ACCT_BusinessA01");
  assert.equal(firstRequest.metadata.approved_customer_price_adjustment_cents, 0);
  assert.equal(firstRequest.metadata.storenest_commission_and_recovery_cents, 500);
  assert.equal(firstRequest.metadata.expected_platform_gross_share_cents, 500);
  assert.equal(secondRequest.split.subaccounts[0].subaccount, "ACCT_BusinessB01");
});

test("unresolved customer pricing or provider fee allocation blocks preauthorization construction", () => {
  const allocation = orderAllocation();
  assert.throws(() => exchange.buildPreauthorizationRequest({
    customerEmail: "customer@example.com", orderId: "order-1", allocation, reference: "sn-pre-order-1",
  }), /pricing remain unresolved/);
  assert.throws(() => exchange.buildPreauthorizationRequest({
    customerEmail: "customer@example.com", orderId: "order-1", allocation, reference: "sn-pre-order-1",
    pricingConfiguration: syntheticPricingConfiguration({ providerFeeBearer: "unresolved" }),
  }), /fee bearer/);
});

test("unverified bank mapping, invalid order values, and insecure callback URLs are rejected", () => {
  assert.throws(() => orderAllocation({ subaccountVerified: false }), /not verified/);
  assert.throws(() => orderAllocation({ subtotalCents: 99 }), /subtotal/);
  assert.throws(() => orderAllocation({ reservedOutstandingFeeCents: -1 }), /outstanding fee/);
  const allocation = orderAllocation();
  assert.throws(() => exchange.buildPreauthorizationRequest({
    customerEmail: "customer@example.com", orderId: "order-1", allocation,
    pricingConfiguration: syntheticPricingConfiguration(),
    reference: "sn-pre-order-1", callbackUrl: "http://example.com/callback",
  }), /HTTPS/);
});

test("authorization, ready status, expiry, and duplicate capture requests cannot release funds", () => {
  assert.throws(() => exchange.assertCaptureEligible(captureSnapshot({ paymentMethod: "pay_on_collection" }), captureTestTime), /Only a card order/);
  assert.throws(() => exchange.assertCaptureEligible(captureSnapshot({ orderStatus: "ready" }), captureTestTime), /not been completed/);
  assert.throws(() => exchange.assertCaptureEligible(captureSnapshot({ collectionPinConsumedAt: null }), captureTestTime), /PIN verification/);
  assert.throws(() => exchange.assertCaptureEligible(captureSnapshot({ paymentState: "payment_captured" }), captureTestTime), /funds are not reserved/);
  assert.throws(() => exchange.assertCaptureEligible(captureSnapshot({ captureAttemptExists: true }), captureTestTime), /already been requested/);
  assert.throws(() => exchange.assertCaptureEligible(captureSnapshot({ authorizationExpiresAt: "2026-11-27T00:00:00.000Z" }), Date.parse("2026-11-28T00:00:00.000Z")), /expired/);
  assert.throws(() => exchange.assertCaptureEligible(captureSnapshot({ captureAmountCents: 10565 }), captureTestTime), /exceeds/);
  assert.equal(exchange.assertCaptureEligible(captureSnapshot(), captureTestTime), true);
  assert.throws(() => exchange.transitionPaymentState("authorized", "capture_requested"), /not allowed/);
});

test("capture orchestration calls the trusted database claim before Paystack and does not trust browser state", async () => {
  const calls = [];
  const repository = {
    async claimCaptureForCompletedCollection(id) {
      calls.push(["claim", id]);
      return atomicCaptureClaim();
    },
    async recordCaptureProviderResponse(id, response) { calls.push(["persist", id, response.data.status]); },
    async recordCaptureTransportUncertainty() {},
  };
  const provider = {
    async capturePreauthorization(request) {
      calls.push(["capture", request.reference, request.amountCents]);
      return { status: true, data: { status: "ongoing" } };
    },
  };

  const result = await exchange.requestCaptureAfterVerifiedCollection({ orderId: "order-1", repository, provider, now: captureTestTime });
  assert.deepEqual(calls, [
    ["claim", "order-1"],
    ["capture", "sn-pre-test-order-001", 10564],
    ["persist", "capture-attempt-1", "ongoing"],
  ]);
  assert.equal(result.providerStatus, "ongoing");
  assert.equal(result.settlementStatus, "pending_reconciliation");
});

test("duplicate capture claims do not call Paystack twice", async () => {
  let captureCalls = 0;
  const repository = {
    async claimCaptureForCompletedCollection() { return { decision: "already_requested" }; },
    async recordCaptureProviderResponse() {},
    async recordCaptureTransportUncertainty() {},
  };
  const provider = { async capturePreauthorization() { captureCalls += 1; } };
  const result = await exchange.requestCaptureAfterVerifiedCollection({ orderId: "order-1", repository, provider });
  assert.equal(result.requested, false);
  assert.equal(result.decision, "already_requested");
  assert.equal(captureCalls, 0);
});

test("a rejected or incorrect PIN result from the trusted database claim never calls Paystack", async () => {
  let captureCalls = 0;
  const repository = {
    async claimCaptureForCompletedCollection() { return { decision: "not_eligible" }; },
    async recordCaptureProviderResponse() {},
    async recordCaptureTransportUncertainty() {},
  };
  const provider = { async capturePreauthorization() { captureCalls += 1; } };
  const result = await exchange.requestCaptureAfterVerifiedCollection({ orderId: "order-1", repository, provider });
  assert.equal(result.requested, false);
  assert.equal(result.decision, "not_eligible");
  assert.equal(captureCalls, 0);
});

test("parallel calls are serialized by the required atomic repository claim", async () => {
  let claimed = false;
  let captureCalls = 0;
  const repository = {
    async claimCaptureForCompletedCollection() {
      if (claimed) return { decision: "already_requested" };
      claimed = true;
      return atomicCaptureClaim();
    },
    async recordCaptureProviderResponse() {},
    async recordCaptureTransportUncertainty() {},
  };
  const provider = { async capturePreauthorization() { captureCalls += 1; return { data: { status: "ongoing" } }; } };
  const results = await Promise.all([
    exchange.requestCaptureAfterVerifiedCollection({ orderId: "order-1", repository, provider, now: captureTestTime }),
    exchange.requestCaptureAfterVerifiedCollection({ orderId: "order-1", repository, provider, now: captureTestTime }),
  ]);
  assert.equal(captureCalls, 1);
  assert.equal(results.filter(result => result.requested).length, 1);
});

test("ambiguous network outcomes are not retried as a second capture", async () => {
  let uncertaintyRecorded = false;
  const repository = {
    async claimCaptureForCompletedCollection() { return atomicCaptureClaim(); },
    async recordCaptureProviderResponse() {},
    async recordCaptureTransportUncertainty() { uncertaintyRecorded = true; },
  };
  const provider = { async capturePreauthorization() { throw new Error("temporary failure"); } };
  await assert.rejects(
    exchange.requestCaptureAfterVerifiedCollection({ orderId: "order-1", repository, provider, now: captureTestTime }),
    /outcome is uncertain/,
  );
  assert.equal(uncertaintyRecorded, true);
});

test("Paystack webhook signature validates raw bytes and rejects stale or altered requests", () => {
  const rawBody = Buffer.from('{"event":"preauthorization.capture.success","data":{"id":745}}');
  const timestamp = 1795867200;
  const modernSecret = "whsec_development_test_only";
  const modernHash = crypto.createHmac("sha512", modernSecret).update(`${timestamp}.`).update(rawBody).digest("hex");
  const modern = exchange.verifyPaystackWebhookSignature({
    rawBody,
    paystackSignature: `t=${timestamp},v1=whk_test:${modernHash}`,
    webhookSecret: modernSecret,
    nowSeconds: timestamp,
  });
  assert.deepEqual(modern, { valid: true, method: "paystack-signature", timestampBounded: true });

  const legacySecret = "sk_test_development_only";
  const legacyHash = crypto.createHmac("sha512", legacySecret).update(rawBody).digest("hex");
  const legacy = exchange.verifyPaystackWebhookSignature({ rawBody, legacySignature: legacyHash, apiSecret: legacySecret });
  assert.equal(legacy.valid, true);
  assert.equal(legacy.method, "x-paystack-signature");
  assert.equal(exchange.verifyPaystackWebhookSignature({ rawBody, legacySignature: legacyHash, apiSecret: legacySecret + "x" }).valid, false);
  assert.equal(exchange.verifyPaystackWebhookSignature({
    rawBody,
    paystackSignature: `t=${timestamp},v1=whk_test:${modernHash}`,
    webhookSecret: modernSecret,
    nowSeconds: timestamp + 301,
  }).valid, false);
  assert.throws(() => exchange.parseVerifiedWebhook("not json"), /Invalid Paystack/);
  const largeProviderId = exchange.parseVerifiedWebhook(
    Buffer.from('{"event":"preauthorization.capture.success","data":{"id":18446744073709551615,"transaction_id":18446744073709551614,"reference":"sn-pre-test-order-001"}}'),
  );
  assert.equal(largeProviderId.data.id, "18446744073709551615");
  assert.equal(largeProviderId.data.transaction_id, "18446744073709551614");
});

test("preauthorization webhook validates reference, amount, currency, and provider status", () => {
  const event = captureWebhook();
  const normalized = exchange.validatePreauthorizationEvent(event, {
    reference: "sn-pre-test-order-001", reservedAmountCents: 10564, captureAmountCents: 10564,
  });
  assert.equal(normalized.nextState, "payment_captured");
  assert.equal(normalized.providerTransactionId, "900123");
  assert.throws(() => exchange.validatePreauthorizationEvent(event, {
    reference: "sn-pre-another-order", reservedAmountCents: 10564,
  }), /reference mismatch/);
  assert.throws(() => exchange.validatePreauthorizationEvent({
    ...event, data: { ...event.data, amount: 10563, captured_amount: 10563 },
  }, { reference: event.data.reference, reservedAmountCents: 10564 }), /amount mismatch/);
  assert.throws(() => exchange.validatePreauthorizationEvent({
    ...event, data: { ...event.data, currency: "USD" },
  }, { reference: event.data.reference, reservedAmountCents: 10000 }), /currency mismatch/);
});

test("webhook idempotency key is stable for duplicate provider events", () => {
  const event = captureWebhook();
  const body = JSON.stringify(event);
  assert.equal(exchange.webhookIdempotencyKey(event, body), exchange.webhookIdempotencyKey(event, body));
  assert.notEqual(exchange.webhookIdempotencyKey(event, body), exchange.webhookIdempotencyKey({
    ...event, data: { ...event.data, status: "capture_failed" },
  }, body));
});

test("settlement fee obligations and split shares are reconciled only with both successful account payouts", () => {
  const expected = {
    reference: "sn-pre-test-order-001",
    currency: "ZAR",
    capturedAmountCents: 20564,
    customerPriceAdjustmentCents: 564,
    platformGrossShareCents: 2064,
    businessGrossShareCents: 18500,
    currentCommissionCents: 1000,
    recoveredOutstandingFeeCents: 500,
    subaccountCode: "ACCT_BusinessOne01",
  };
  const observations = {
    capture: { status: "captured", reference: expected.reference, currency: "ZAR", amountCents: 20564, settlementId: "capture-settlement" },
    platformSettlement: {
      status: "success", settlementId: "platform-settlement", reference: expected.reference,
      currency: "ZAR", grossAllocationCents: 2064, providerFeesCents: 564, netSettlementCents: 1500,
    },
    businessSettlement: {
      status: "success", settlementId: "business-settlement", reference: expected.reference,
      currency: "ZAR", subaccountCode: expected.subaccountCode, grossAllocationCents: 18500, netSettlementCents: 18500,
    },
  };
  const result = exchange.reconcileSplitSettlement({ expected, observations });
  assert.equal(result.reconciled, true);
  assert.equal(result.collectedPlatformFeeCents, 1500);
  assert.equal(result.providerFeesCents, 564);
  assert.equal(result.platformNetSettlementCents, 1500);
  assert.throws(() => exchange.reconcileSplitSettlement({
    expected,
    observations: { ...observations, businessSettlement: { ...observations.businessSettlement, status: "pending" } },
  }), /incomplete or mismatched/);
  assert.throws(() => exchange.reconcileSplitSettlement({
    expected,
    observations: { ...observations, platformSettlement: { ...observations.platformSettlement, grossAllocationCents: 1499 } },
  }), /incomplete or mismatched/);
});

test("publisher commission requires completed exchange and reconciled StoreNest fee only", () => {
  const reconciliation = { reconciled: true };
  assert.deepEqual(exchange.publisherCommissionEligibility({
    orderStatus: "ready", settlementReconciliation: reconciliation, feeCollectionCents: 1000,
    publisherId: "publisher-1", commissionRateBps: 1500,
  }), { eligible: false, commissionCents: 0 });
  assert.deepEqual(exchange.publisherCommissionEligibility({
    orderStatus: "completed", settlementReconciliation: { reconciled: false }, feeCollectionCents: 1000,
    publisherId: "publisher-1", commissionRateBps: 1500,
  }), { eligible: false, commissionCents: 0 });
  const earned = exchange.publisherCommissionEligibility({
    orderStatus: "completed", settlementReconciliation: reconciliation, feeCollectionCents: 1000,
    publisherId: "publisher-1", commissionRateBps: 1500,
  });
  assert.equal(earned.eligible, true);
  assert.equal(earned.commissionCents, 150);
  assert.equal(earned.eligibleFeeCents, 1000);
  assert.equal(exchange.publisherCommissionEligibility({
    orderStatus: "completed", settlementReconciliation: { reconciled: true, collectedPlatformFeeCents: 1000 },
    feeCollectionCents: 1001, publisherId: "publisher-1", commissionRateBps: 1500,
  }).eligible, false);
  assert.equal(exchange.publisherCommissionEligibility({
    orderStatus: "completed", settlementReconciliation: reconciliation, feeCollectionCents: 0,
    publisherId: null, commissionRateBps: 1500,
  }).eligible, false);
});

test("cancel, release, refund, dispute, chargeback, and expiry remain distinct states", () => {
  assert.equal(exchange.transitionPaymentState("funds_reserved", "exchange_confirmed"), "exchange_confirmed");
  assert.equal(exchange.transitionPaymentState("exchange_confirmed", "capture_requested"), "capture_requested");
  assert.equal(exchange.transitionPaymentState("payment_captured", "refund_pending"), "refund_pending");
  assert.equal(exchange.transitionPaymentState("payment_captured", "disputed"), "disputed");
  assert.equal(exchange.transitionPaymentState("disputed", "chargeback"), "chargeback");
  assert.equal(exchange.transitionPaymentState("awaiting_authorization", "abandoned"), "abandoned");
  assert.throws(() => exchange.transitionPaymentState("expired", "capture_requested"), /not allowed/);
  assert.throws(() => exchange.transitionPaymentState("authorized", "capture_requested"), /not allowed/);
  assert.throws(() => exchange.transitionPaymentState("ready", "captured"), /Unknown payment state/);
});

test("test client refuses live keys, production, and unrelated deployment branches", () => {
  const base = {
    PAYSTACK_SECRET_KEY: "sk_test_example_only",
    PAYSTACK_TEST_MODE: "true",
    NODE_ENV: "development",
    STORENEST_PAYMENT_BRANCH: "feat/paystack-card-payments",
    PAYSTACK_PREAUTHORIZATION_APPROVAL_REFERENCE: "synthetic-preauthorization-approval",
  };
  assert.throws(() => createPaystackTestClient({ env: { ...base, PAYSTACK_SECRET_KEY: "sk_live_do-not-use" } }), /test secret/);
  assert.throws(() => createPaystackTestClient({ env: { ...base, VERCEL_ENV: "production" } }), /disabled in production/);
  assert.throws(() => createPaystackTestClient({ env: { ...base, VERCEL_GIT_COMMIT_REF: "main" } }), /development branch/);
  assert.throws(() => createPaystackTestClient({ env: { ...base, PAYSTACK_TEST_MODE: "false" } }), /not explicitly enabled/);
});

test("test client initializes an expiring release-only preauthorization over HTTPS", async () => {
  const requests = [];
  const client = createPaystackTestClient({
    env: {
      PAYSTACK_SECRET_KEY: "sk_test_example_only",
      PAYSTACK_TEST_MODE: "true",
      NODE_ENV: "development",
      STORENEST_PAYMENT_BRANCH: "feat/paystack-card-payments",
      PAYSTACK_PRICING_POLICY_STATUS: "confirmed",
      PAYSTACK_PRICING_POLICY_REFERENCE: "synthetic-test-pricing-fixture",
      PAYSTACK_PREAUTH_FEE_BEARER: "account",
      PAYSTACK_PREAUTHORIZATION_APPROVAL_REFERENCE: "synthetic-preauthorization-approval",
    },
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      const payload = url.endsWith("/subaccount/ACCT_Synthetic01")
        ? '{"status":true,"data":{"id":12345,"subaccount_code":"ACCT_Synthetic01"}}'
        : url.endsWith("/transaction/verify/900812")
          ? '{"status":true,"data":{"id":18446744073709551615,"reference":"sn-pre-order-1"}}'
          : '{"status":true,"data":{"reference":"sn-pre-order-1"},"meta":{"pageCount":1}}';
      return { ok: true, status: 200, async text() { return payload; } };
    },
  });
  const payload = exchange.buildPreauthorizationRequest({
    customerEmail: "customer@example.com", orderId: "order-1", allocation: orderAllocation(),
    pricingConfiguration: syntheticPricingConfiguration(), reference: "sn-pre-order-1",
  });
  const response = await client.initializePreauthorization(payload);
  assert.equal(response.status, true);
  assert.equal(requests[0].url, "https://api.paystack.co/preauthorization/initialize");
  assert.equal(requests[0].options.redirect, "error");
  assert.equal(requests[0].options.headers.Authorization, "Bearer sk_test_example_only");
  assert.equal(JSON.parse(requests[0].options.body).expire_action, "release");
  assert.equal(JSON.parse(requests[0].options.body).split.subaccounts.length, 1);

  await client.listSettlements({ subaccountId: 12345 });
  assert.match(requests[1].url, /subaccount=12345/);
  await client.listSettlements({ subaccountId: "none", status: "success", from: "2026-11-28T00:00:00.000Z" });
  assert.match(requests[2].url, /subaccount=none/);
  assert.match(requests[2].url, /status=success/);
  await client.fetchSubaccount({ subaccountCode: "ACCT_Synthetic01" });
  assert.equal(requests[3].url, "https://api.paystack.co/subaccount/ACCT_Synthetic01");
  const verification = await client.verifyTransaction({ idOrReference: "900812" });
  assert.equal(requests[4].url, "https://api.paystack.co/transaction/verify/900812");
  assert.equal(verification.data.id, "18446744073709551615");
});

test("test client refuses preauthorization without an explicit pricing approval", async () => {
  let requests = 0;
  const client = createPaystackTestClient({
    env: {
      PAYSTACK_SECRET_KEY: "sk_test_example_only",
      PAYSTACK_TEST_MODE: "true",
      NODE_ENV: "development",
      STORENEST_PAYMENT_BRANCH: "feat/paystack-card-payments",
      PAYSTACK_PREAUTHORIZATION_APPROVAL_REFERENCE: "synthetic-preauthorization-approval",
    },
    fetchImpl: async () => { requests += 1; throw new Error("Network must not be reached"); },
  });
  const payload = exchange.buildPreauthorizationRequest({
    customerEmail: "customer@example.com", orderId: "order-1", allocation: orderAllocation(),
    pricingConfiguration: syntheticPricingConfiguration(), reference: "sn-pre-order-1",
  });
  await assert.rejects(() => client.initializePreauthorization(payload), /pricing remains unresolved/);
  assert.equal(requests, 0);
});
