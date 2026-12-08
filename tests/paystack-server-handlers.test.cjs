"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");
const { createPaymentHandlers } = require("../server/paystack/handlers.cjs");

const USER_ID = "00000000-0000-4000-8000-000000000101";
const OWNER_ID = "00000000-0000-4000-8000-000000000102";
const ORDER_ID = "00000000-0000-4000-8000-000000000401";
const PAYMENT_ID = "00000000-0000-4000-8000-000000000501";
const CAPTURE_ID = "00000000-0000-4000-8000-000000000601";
const REFERENCE = "sn-pre-test-order-0001";
const WEBHOOK_SECRET = "whsec_synthetic_test_only";
const NOW = Date.parse("2026-11-29T12:00:00.000Z");

function makeOrder(overrides = {}) {
  return {
    id: ORDER_ID,
    business_id: "00000000-0000-4000-8000-000000000301",
    customer_user_id: USER_ID,
    payment_method: "card",
    payment_status: "pending",
    status: "new",
    subtotal: "100.00",
    actorRole: "customer",
    ...overrides,
  };
}

function makeAttempt(overrides = {}) {
  return {
    paymentAttemptId: PAYMENT_ID,
    captureAttemptId: CAPTURE_ID,
    captureState: "requested",
    orderId: ORDER_ID,
    reference: REFERENCE,
    paymentState: "funds_reserved",
    settlementState: "not_started",
    amountCents: 10000,
    orderSubtotalCents: 10000,
    customerPriceAdjustmentCents: 0,
    currentCommissionCents: 500,
    recoveredFeeCents: 0,
    platformShareCents: 500,
    businessShareCents: 9500,
    subaccountCode: "ACCT_Synthetic01",
    authorizationExpiresAt: "2026-12-04T12:00:00.000Z",
    providerTransactionId: null,
    ...overrides,
  };
}

function makeHarness(overrides = {}) {
  const calls = [];
  const state = {
    order: makeOrder(),
    attempt: makeAttempt({ paymentState: "not_started", captureAttemptId: null }),
    claimDecision: "claimed",
    ...overrides.state,
  };
  let captureClaimed = false;
  const repository = {
    async authenticateUser(token) {
      calls.push(["auth", token]);
      if (token !== "synthetic-user-token-1234567890") return null;
      return { id: USER_ID, email: "customer@example.test" };
    },
    async getCustomerOrder(id) {
      calls.push(["customer-order", id]);
      if (overrides.noCustomerOrder) return null;
      return state.order;
    },
    async getBusinessOrder(id) {
      calls.push(["business-order", id]);
      if (overrides.noBusinessOrder) return null;
      return { ...state.order, actorRole: "business_owner" };
    },
    async getOrderForActor(id) {
      calls.push(["actor-order", id]);
      return state.order.customer_user_id === USER_ID ? state.order : null;
    },
    async getCardAttemptByReference(reference) {
      calls.push(["attempt-ref", reference]);
      return reference === state.attempt.reference ? state.attempt : null;
    },
    async getCardAttemptByOrderId(orderId) {
      calls.push(["attempt-order", orderId]);
      return state.attempt.paymentState === "not_started" ? null : state.attempt;
    },
    async createCardPaymentAttempt(input) {
      calls.push(["create-attempt", input]);
      state.attempt = makeAttempt({
        reference: input.reference,
        paymentState: "awaiting_authorization",
        captureAttemptId: null,
      });
      return {
        paymentAttemptId: PAYMENT_ID,
        reference: input.reference,
        amountCents: 10000,
        orderSubtotalCents: 10000,
        customerPriceAdjustmentCents: input.customerPriceAdjustmentCents,
        currentCommissionCents: 500,
        recoveredFeeCents: 0,
        platformShareCents: 500,
        businessShareCents: 9500,
        subaccountCode: "ACCT_Synthetic01",
      };
    },
    async recordCardFundsReserved(input) {
      calls.push(["reserved", input]);
      state.attempt.paymentState = "funds_reserved";
      return { payment_state: "funds_reserved", duplicate: false };
    },
    async recordCardResolution(input) {
      calls.push(["resolution", input]);
      state.attempt.paymentState = input.resolution;
    },
    async claimCaptureForCompletedCollection(orderId) {
      calls.push(["claim-capture", orderId]);
      if (overrides.concurrentClaim) {
        if (captureClaimed) return { decision: "duplicate" };
        captureClaimed = true;
      }
      if (state.claimDecision !== "claimed") return { decision: state.claimDecision };
      return {
        decision: "claimed",
        captureAttemptId: CAPTURE_ID,
        paymentAttemptId: PAYMENT_ID,
        reference: REFERENCE,
        amountCents: 10000,
        authorizationExpiresAt: "2026-12-04T12:00:00.000Z",
      };
    },
    async recordCaptureProviderResponse(id, response, claim) {
      calls.push(["capture-response", id, response.data.status, claim.reference]);
    },
    async recordCaptureTransportUncertainty(id) { calls.push(["capture-uncertain", id]); },
    async recordCardCaptureResult(input) { calls.push(["capture-webhook", input]); },
    async recordCardAuthorizationRelease(input) { calls.push(["release", input]); },
    async recordCardReleaseFailure(input) { calls.push(["release-failed", input]); },
  };
  const provider = {
    async initializePreauthorization(input) {
      calls.push(["initialize-provider", input]);
      return overrides.initializeResponse ?? {
        status: true,
        data: { reference: input.reference, authorization_url: "https://checkout.paystack.com/synthetic-code" },
      };
    },
    async verifyPreauthorization({ reference }) {
      calls.push(["verify-provider", reference]);
      return overrides.verifyResponse ?? {
        status: true,
        data: { id: 711, reference, amount: 10000, currency: "ZAR", status: "reserved" },
      };
    },
    async capturePreauthorization(input) {
      calls.push(["capture-provider", input]);
      if (overrides.captureError) throw new Error("simulated timeout");
      return overrides.captureResponse ?? {
        status: true,
        data: { id: 991, status: "ongoing", reference: input.reference, amount: input.amountCents, currency: "ZAR" },
      };
    },
    async releasePreauthorization({ reference }) {
      calls.push(["release-provider", reference]);
      return overrides.releaseResponse ?? { status: true, data: { id: 992, status: "released", reference } };
    },
  };
  const handlers = createPaymentHandlers({
    repository,
    provider,
    pricingResolver: overrides.pricingResolver ?? (async () => ({
      status: "confirmed",
      approvalReference: "synthetic-mock-pricing-only",
      customerPriceAdjustmentCents: 0,
      providerFeeBearer: "account",
    })),
    webhookSecret: WEBHOOK_SECRET,
    apiSecret: "sk_test_synthetic_only",
    callbackUrl: "https://storenest-git-feat-paystack-card-payments.vercel.app/api/paystack/callback",
    storefrontReturnUrl: overrides.storefrontReturnUrl,
    now: () => NOW,
    resolutionOperationsEnabled: overrides.resolutionOperationsEnabled ?? false,
  });
  return { handlers, repository, provider, calls, state };
}

function request(overrides = {}) {
  return {
    method: "POST",
    headers: {
      authorization: "Bearer synthetic-user-token-1234567890",
      origin: "https://storenest-git-feat-paystack-card-payments.vercel.app",
      host: "storenest-git-feat-paystack-card-payments.vercel.app",
      "content-type": "application/json",
    },
    body: { orderId: ORDER_ID },
    ...overrides,
  };
}

async function invoke(handler, req) {
  const res = {
    code: 200,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.code = code; return this; },
    json(value) { this.body = value; return this; },
    end() { return this; },
  };
  await handler(req, res);
  return res;
}

function signedWebhook(event, timestamp = Math.floor(NOW / 1000)) {
  const rawBody = Buffer.from(JSON.stringify(event));
  const signature = crypto.createHmac("sha512", WEBHOOK_SECRET).update(`${timestamp}.`).update(rawBody).digest("hex");
  return {
    method: "POST",
    headers: {
      "paystack-signature": `t=${timestamp},v1=whk_synthetic:${signature}`,
      "content-type": "application/json",
    },
    rawBody,
  };
}

test("initialization derives the amount and one-business split on the server", async () => {
  const { handlers, calls } = makeHarness();
  const response = await invoke(handlers.initialize, request());
  assert.equal(response.code, 201);
  assert.equal(response.body.paymentState, "awaiting_authorization");
  assert.equal(response.body.orderId, ORDER_ID);
  assert.equal(response.body.authorizationUrl, "https://checkout.paystack.com/synthetic-code");
  const create = calls.find(call => call[0] === "create-attempt")[1];
  assert.equal(create.customerPriceAdjustmentCents, 0);
  const initialize = calls.find(call => call[0] === "initialize-provider")[1];
  assert.equal(initialize.amount, 10000);
  assert.equal(initialize.split.subaccounts.length, 1);
  assert.equal(initialize.split.subaccounts[0].share, 9500);
  assert.equal(initialize.metadata.storenest_commission_and_recovery_cents, 500);
});

test("nonzero adjustments fail before creating an attempt or contacting Paystack", async () => {
  for (const adjustment of [-1, 1]) {
    const { handlers, calls } = makeHarness({ pricingResolver: async () => ({
      status: "confirmed", approvalReference: "synthetic", providerFeeBearer: "account",
      customerPriceAdjustmentCents: adjustment,
    }) });
    const response = await invoke(handlers.initialize, request());
    assert.equal(response.body.error, "customer_pricing_unresolved");
    assert.equal(calls.some(([name]) => ["create-attempt", "initialize-provider"].includes(name)), false);
  }
});

test("duplicate initialization is rejected before another provider request or fee reservation", async () => {
  const existing = makeHarness({ state: { attempt: makeAttempt({ paymentState: "awaiting_authorization" }) } });
  const response = await invoke(existing.handlers.initialize, request());
  assert.equal(response.code, 409);
  assert.equal(response.body.error, "payment_attempt_already_exists");
  assert.equal(existing.calls.some(call => call[0] === "create-attempt"), false);
  assert.equal(existing.calls.some(call => call[0] === "initialize-provider"), false);
});

test("browser supplied prices, business identities, extra fields, and insecure origins are rejected", async () => {
  const first = makeHarness();
  const alteredPrice = await invoke(first.handlers.initialize, request({ body: { orderId: ORDER_ID, amount: 1 } }));
  assert.equal(alteredPrice.code, 400);
  assert.equal(first.calls.some(call => call[0] === "create-attempt"), false);

  const second = makeHarness();
  const forgedBusiness = await invoke(second.handlers.initialize, request({ body: { orderId: ORDER_ID, businessId: "other" } }));
  assert.equal(forgedBusiness.code, 400);
  assert.equal(second.calls.some(call => call[0] === "initialize-provider"), false);

  const third = makeHarness();
  const wrongOrigin = await invoke(third.handlers.initialize, request({ headers: { ...request().headers, origin: "https://attacker.example" } }));
  assert.equal(wrongOrigin.code, 403);
});

test("Pay on Collection and non-owned orders cannot initialize card payment", async () => {
  const poc = makeHarness({ state: { order: makeOrder({ payment_method: "pay_on_collection" }) } });
  const pocResult = await invoke(poc.handlers.initialize, request());
  assert.equal(pocResult.code, 404);
  assert.equal(poc.calls.some(call => call[0] === "initialize-provider"), false);

  const nonOwned = makeHarness({ noCustomerOrder: true });
  const nonOwnedResult = await invoke(nonOwned.handlers.initialize, request());
  assert.equal(nonOwnedResult.code, 404);
});

test("unresolved pricing blocks provider initialization before reserving a database attempt", async () => {
  const { handlers, calls } = makeHarness({ pricingResolver: async () => { throw new Error("pricing unresolved"); } });
  const response = await invoke(handlers.initialize, request());
  assert.equal(response.code, 503);
  assert.equal(calls.some(call => call[0] === "create-attempt"), false);
  assert.equal(calls.some(call => call[0] === "initialize-provider"), false);
});

test("invalid fractional order totals fail server validation", async () => {
  const harness = makeHarness({ state: { order: makeOrder({ subtotal: "100.001" }) } });
  const response = await invoke(harness.handlers.initialize, request());
  assert.equal(response.code, 422);
  assert.equal(harness.calls.some(call => call[0] === "create-attempt"), false);
});

test("callback verifies with Paystack and never uses browser query data as payment evidence", async () => {
  const { handlers, calls } = makeHarness();
  const response = await invoke(handlers.callback, {
    method: "GET",
    headers: {},
    query: { reference: REFERENCE, status: "success", amount: "1" },
  });
  assert.equal(response.code, 200);
  assert.equal(response.body.paymentState, "authorization_verified_waiting_for_webhook");
  assert.deepEqual(calls.filter(call => call[0] === "verify-provider").length, 1);
  assert.equal(calls.some(call => call[0] === "reserved"), false);
});

test("browser callback redirects only to a same-origin storefront after provider verification", async () => {
  const { handlers, calls } = makeHarness({
    storefrontReturnUrl(slug) {
      return slug === "one-store"
        ? "https://storenest-git-feat-paystack-card-payments.vercel.app/storefront.html?slug=one-store&paystackReturn=1"
        : undefined;
    },
  });
  const response = await invoke(handlers.callback, {
    method: "GET",
    headers: { accept: "text/html" },
    query: { reference: REFERENCE, returnSlug: "one-store", status: "success" },
  });
  assert.equal(response.code, 303);
  assert.equal(response.headers.Location, "https://storenest-git-feat-paystack-card-payments.vercel.app/storefront.html?slug=one-store&paystackReturn=1");
  assert.equal(response.headers["Cache-Control"], "no-store");
  assert.equal(calls.filter(call => call[0] === "verify-provider").length, 1);
  assert.equal(calls.some(call => call[0] === "reserved"), false);
});

test("callback rejects mismatched provider amount and cannot mark an order paid", async () => {
  const { handlers, calls } = makeHarness({
    verifyResponse: { status: true, data: { id: 7, reference: REFERENCE, amount: 9999, currency: "ZAR", status: "reserved" } },
  });
  const response = await invoke(handlers.callback, { method: "GET", headers: {}, query: { reference: REFERENCE } });
  assert.equal(response.code, 409);
  assert.equal(calls.some(call => call[0] === "reserved"), false);
});

test("bad and stale webhook signatures are rejected before database lookups", async () => {
  const harness = makeHarness();
  const bad = signedWebhook({ event: "preauthorization.reserve.success", data: { id: 711, reference: REFERENCE } });
  bad.headers["paystack-signature"] = "t=1,v1=whk_bad:00";
  const response = await invoke(harness.handlers.webhook, bad);
  assert.equal(response.code, 401);
  assert.equal(harness.calls.some(call => call[0] === "attempt-ref"), false);

  const stale = signedWebhook({ event: "preauthorization.reserve.success", data: { id: 711, reference: REFERENCE } }, 1);
  const staleResponse = await invoke(harness.handlers.webhook, stale);
  assert.equal(staleResponse.code, 401);
});

test("verified reserve webhook validates ZAR amount and records reserved funds once", async () => {
  const harness = makeHarness({ state: { attempt: makeAttempt({ paymentState: "awaiting_authorization", captureAttemptId: null }) } });
  const event = {
    event: "preauthorization.reserve.success",
    data: { id: 711, status: "reserved", reference: REFERENCE, amount: 10000, currency: "ZAR", expiry_date: "2026-12-04T12:00:00.000Z" },
  };
  const response = await invoke(harness.handlers.webhook, signedWebhook(event));
  assert.equal(response.code, 200);
  assert.equal(response.body.paymentState, "funds_reserved");
  assert.equal(harness.calls.filter(call => call[0] === "reserved").length, 1);
  assert.equal(harness.calls.find(call => call[0] === "reserved")[1].amountCents, 10000);
});

test("incorrect amount, currency, or expiry in a signed reservation webhook is not recorded", async () => {
  const cases = [
    { amount: 9999, currency: "ZAR", expiry_date: "2026-12-04T12:00:00.000Z" },
    { amount: 10000, currency: "USD", expiry_date: "2026-12-04T12:00:00.000Z" },
    { amount: 10000, currency: "ZAR", expiry_date: "bad-date" },
  ];
  for (const data of cases) {
    const harness = makeHarness({ state: { attempt: makeAttempt({ paymentState: "awaiting_authorization", captureAttemptId: null }) } });
    const event = { event: "preauthorization.reserve.success", data: { ...data, id: 711, status: "reserved", reference: REFERENCE } };
    const response = await invoke(harness.handlers.webhook, signedWebhook(event));
    assert.equal(response.code, data.expiry_date === "bad-date" ? 422 : 422);
    assert.equal(harness.calls.some(call => call[0] === "reserved"), false);
  }
});

test("duplicate and out-of-order reservation webhooks are acknowledged without rewinding state", async () => {
  const harness = makeHarness({ state: { attempt: makeAttempt({ paymentState: "awaiting_authorization", captureAttemptId: null }) } });
  const event = {
    event: "preauthorization.reserve.success",
    data: { id: 711, status: "reserved", reference: REFERENCE, amount: 10000, currency: "ZAR", expiry_date: "2026-12-04T12:00:00.000Z" },
  };
  const raw = signedWebhook(event);
  await invoke(harness.handlers.webhook, raw);
  const duplicate = await invoke(harness.handlers.webhook, raw);
  assert.equal(duplicate.code, 200);
  assert.equal(harness.calls.filter(call => call[0] === "reserved").length, 1);

  harness.state.attempt.paymentState = "payment_captured";
  const stale = await invoke(harness.handlers.webhook, signedWebhook(event));
  assert.equal(stale.code, 200);
  assert.equal(stale.body.duplicateOrStale, true);
});

test("capture webhooks record provider evidence only after a database PIN capture claim", async () => {
  const harness = makeHarness({ state: { attempt: makeAttempt({ paymentState: "capture_requested" }) } });
  const event = {
    event: "preauthorization.capture.success",
    data: { id: 812, status: "captured", reference: REFERENCE, amount: 10000, captured_amount: 10000, currency: "ZAR", transaction_id: "900812" },
  };
  const response = await invoke(harness.handlers.webhook, signedWebhook(event));
  assert.equal(response.code, 200);
  const saved = harness.calls.find(call => call[0] === "capture-webhook")[1];
  assert.equal(saved.providerStatus, "captured");
  assert.equal(saved.transactionId, "900812");
  assert.equal(saved.amountCents, 10000);

  const withoutClaim = makeHarness({ state: { attempt: makeAttempt({ captureAttemptId: null, paymentState: "funds_reserved" }) } });
  const ignored = await invoke(withoutClaim.handlers.webhook, signedWebhook(event));
  assert.equal(ignored.code, 200);
  assert.equal(withoutClaim.calls.some(call => call[0] === "capture-webhook"), false);
});

test("capture endpoint delegates PIN consumption and duplicate prevention to the atomic database claim", async () => {
  const harness = makeHarness({ state: { order: makeOrder({ actorRole: "business_owner", status: "completed" }) } });
  const response = await invoke(harness.handlers.capture, request());
  assert.equal(response.code, 202);
  assert.equal(response.body.requested, true);
  assert.equal(harness.calls.some(call => call[0] === "capture-provider"), true);

  const badPin = makeHarness({ state: { claimDecision: "not_eligible" } });
  const badPinResponse = await invoke(badPin.handlers.capture, request());
  assert.equal(badPinResponse.code, 409);
  assert.equal(badPin.calls.some(call => call[0] === "capture-provider"), false);

  const duplicate = makeHarness({ state: { claimDecision: "duplicate" } });
  await invoke(duplicate.handlers.capture, request());
  assert.equal(duplicate.calls.some(call => call[0] === "capture-provider"), false);
});

test("concurrent capture requests cause one provider call and uncertain outcomes are recorded", async () => {
  const concurrent = makeHarness({ concurrentClaim: true });
  const [one, two] = await Promise.all([
    invoke(concurrent.handlers.capture, request()),
    invoke(concurrent.handlers.capture, request()),
  ]);
  assert.equal(concurrent.calls.filter(call => call[0] === "capture-provider").length, 1);
  assert.equal([one.code, two.code].filter(code => code === 202).length, 1);

  const uncertain = makeHarness({ captureError: true });
  const result = await invoke(uncertain.handlers.capture, request());
  assert.equal(result.code, 503);
  assert.equal(uncertain.calls.some(call => call[0] === "capture-uncertain"), true);
});

test("release remains disabled unless controlled operations are explicitly enabled", async () => {
  const disabled = makeHarness();
  const response = await invoke(disabled.handlers.release, request());
  assert.equal(response.code, 503);
  assert.equal(disabled.calls.some(call => call[0] === "release-provider"), false);
});

test("enabled release requires a cancelled order and records Paystack evidence", async () => {
  const notCancelled = makeHarness({ resolutionOperationsEnabled: true });
  const rejected = await invoke(notCancelled.handlers.release, request());
  assert.equal(rejected.code, 409);
  assert.equal(notCancelled.calls.some(call => call[0] === "release-provider"), false);

  const allowed = makeHarness({
    resolutionOperationsEnabled: true,
    state: {
      order: makeOrder({ actorRole: "business_owner", status: "cancelled" }),
      attempt: makeAttempt({ paymentState: "funds_reserved", captureAttemptId: null }),
    },
  });
  const released = await invoke(allowed.handlers.release, request());
  assert.equal(released.code, 200);
  assert.equal(released.body.paymentState, "authorization_released");
  assert.equal(allowed.calls.some(call => call[0] === "release"), true);
});

test("status endpoint keeps Pay on Collection unchanged and rejects unrelated users", async () => {
  const poc = makeHarness({ state: { order: makeOrder({ payment_method: "pay_on_collection" }) } });
  const response = await invoke(poc.handlers.status, {
    method: "GET",
    headers: { authorization: "Bearer synthetic-user-token-1234567890" },
    query: { orderId: ORDER_ID },
  });
  assert.equal(response.code, 200);
  assert.equal(response.body.paymentState, "not_applicable");

  const inaccessible = makeHarness({ state: { order: makeOrder({ customer_user_id: OWNER_ID, actorRole: "customer" }) } });
  const hidden = await invoke(inaccessible.handlers.status, {
    method: "GET",
    headers: { authorization: "Bearer synthetic-user-token-1234567890" },
    query: { orderId: ORDER_ID },
  });
  assert.equal(hidden.code, 404);
});
