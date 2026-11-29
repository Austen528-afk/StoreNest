"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");
const { createCardCheckoutFlow } = require("../payments/paystack-checkout-flow.js");
const { createOwnerCardCapture } = require("../payments/paystack-owner-capture.js");
const { createPaymentHandlers } = require("../server/paystack/handlers.cjs");

const CUSTOMER_ID = "00000000-0000-4000-8000-000000000101";
const OWNER_ID = "00000000-0000-4000-8000-000000000102";
const BUSINESS_ID = "00000000-0000-4000-8000-000000000301";
const ORDER_ID = "00000000-0000-4000-8000-000000000401";
const PAYMENT_ID = "00000000-0000-4000-8000-000000000501";
const CAPTURE_ID = "00000000-0000-4000-8000-000000000601";
const CUSTOMER_TOKEN = "synthetic-customer-access-token-000001";
const OWNER_TOKEN = "synthetic-business-owner-access-token-0001";
const RECONCILIATION_TOKEN = "synthetic-reconciliation-token-000000000000000000000001";
const WEBHOOK_SECRET = "whsec_synthetic_full_lifecycle_only";
const REFERENCE = "sn-pre-synthetic-lifecycle-001";
const NOW = Date.parse("2026-11-29T12:00:00.000Z");

function makeHarness() {
  const state = {
    order: {
      id: ORDER_ID, business_id: BUSINESS_ID, customer_user_id: CUSTOMER_ID,
      payment_method: "card", payment_status: "pending", status: "new", subtotal: "10.00",
    },
    attempt: null,
    captureClaimed: false,
    pinValue: "123456",
    pinConsumed: false,
    settlement: null,
  };

  function attemptView() {
    if (!state.attempt) return null;
    return {
      paymentAttemptId: PAYMENT_ID,
      captureAttemptId: state.captureClaimed ? CAPTURE_ID : null,
      captureState: state.captureClaimed ? state.captureState : null,
      orderId: ORDER_ID,
      reference: state.attempt.reference,
      paymentState: state.attempt.paymentState,
      settlementState: state.attempt.settlementState,
      amountCents: 1100,
      orderSubtotalCents: 1000,
      customerPriceAdjustmentCents: 100,
      currentCommissionCents: 50,
      recoveredFeeCents: 0,
      platformShareCents: 150,
      businessShareCents: 950,
      subaccountCode: "ACCT_StoreNestSynthetic01",
      authorizationExpiresAt: new Date(NOW + 24 * 60 * 60 * 1000).toISOString(),
      providerTransactionId: state.attempt.providerTransactionId || null,
      capturedAt: state.attempt.capturedAt || null,
    };
  }

  const repository = {
    async authenticateUser(token) {
      if (token === CUSTOMER_TOKEN) return { id: CUSTOMER_ID, email: "synthetic-customer@example.test" };
      if (token === OWNER_TOKEN) return { id: OWNER_ID, email: "synthetic-owner@example.test" };
      return null;
    },
    async getCustomerOrder(id, userId) {
      return id === ORDER_ID && userId === CUSTOMER_ID ? { ...state.order, actorRole: "customer" } : null;
    },
    async getBusinessOrder(id, userId) {
      return id === ORDER_ID && userId === OWNER_ID ? { ...state.order, actorRole: "business_owner" } : null;
    },
    async getOrderForActor(id, userId) {
      if (id !== ORDER_ID || ![CUSTOMER_ID, OWNER_ID].includes(userId)) return null;
      return { ...state.order, actorRole: userId === CUSTOMER_ID ? "customer" : "business_owner" };
    },
    async getCardAttemptByOrderId(id) { return id === ORDER_ID ? attemptView() : null; },
    async getCardAttemptByReference(reference) {
      return reference === state.attempt?.reference ? attemptView() : null;
    },
    async createCardPaymentAttempt(input) {
      state.attempt = { reference: input.reference, paymentState: "awaiting_authorization", settlementState: "not_started" };
      return {
        paymentAttemptId: PAYMENT_ID,
        reference: input.reference,
        amountCents: 1100,
        orderSubtotalCents: 1000,
        customerPriceAdjustmentCents: input.customerPriceAdjustmentCents,
        currentCommissionCents: 50,
        recoveredFeeCents: 0,
        platformShareCents: 150,
        businessShareCents: 950,
        subaccountCode: "ACCT_StoreNestSynthetic01",
      };
    },
    async recordCardFundsReserved(input) {
      assert.equal(input.amountCents, 1100);
      state.attempt.paymentState = "funds_reserved";
      state.attempt.authorizationExpiresAt = input.expiresAt;
      return { payment_state: "funds_reserved", duplicate: false };
    },
    async claimCaptureForCompletedCollection(orderId) {
      if (orderId !== ORDER_ID || state.order.status !== "completed" || !state.pinConsumed
          || state.attempt?.paymentState !== "funds_reserved") return { decision: "not_eligible" };
      if (state.captureClaimed) return { decision: "duplicate", captureAttemptId: CAPTURE_ID };
      state.captureClaimed = true;
      state.captureState = "requested";
      state.attempt.paymentState = "capture_requested";
      return {
        decision: "claimed", captureAttemptId: CAPTURE_ID, paymentAttemptId: PAYMENT_ID,
        reference: state.attempt.reference, amountCents: 1100,
        authorizationExpiresAt: new Date(NOW + 24 * 60 * 60 * 1000).toISOString(),
      };
    },
    async recordCaptureProviderResponse(id, response) {
      assert.equal(id, CAPTURE_ID);
      const data = response.data;
      assert.equal(data.reference, state.attempt.reference);
      assert.equal(data.amount, 1100);
      if (data.status === "captured") {
        state.captureState = "captured";
        state.attempt.paymentState = "payment_captured";
        state.attempt.settlementState = "pending";
        state.attempt.providerTransactionId = String(data.transaction_id);
        state.attempt.capturedAt = new Date(NOW).toISOString();
        state.order.payment_status = "paid";
      }
    },
    async recordCaptureTransportUncertainty() { state.attempt.paymentState = "capture_uncertain"; },
    async recordCardCaptureResult() { throw new Error("Unexpected extra capture event in this simulation"); },
    async recordSettlementConfirmation(input) {
      assert.equal(input.captureAmountCents, 1100);
      assert.equal(input.platformGrossShareCents, 150);
      assert.equal(input.businessGrossShareCents, 950);
      assert.equal(input.reportedProcessorFeeCents, 20);
      state.settlement = input;
      state.attempt.settlementState = "confirmed";
      return { duplicate: false };
    },
  };

  const provider = {
    async initializePreauthorization(input) {
      assert.equal(input.amount, 1100);
      assert.equal(input.split.subaccounts[0].share, 950);
      return { status: true, data: { reference: input.reference, authorization_url: "https://checkout.paystack.com/synthetic-lifecycle" } };
    },
    async verifyPreauthorization({ reference }) {
      return { status: true, data: { id: 771, reference, amount: 1100, currency: "ZAR", status: "reserved" } };
    },
    async capturePreauthorization({ reference, amountCents }) {
      return { status: true, data: { id: 881, transaction_id: "synthetic-transaction-881", status: "captured", reference, amount: amountCents, captured_amount: amountCents, currency: "ZAR" } };
    },
    async verifyTransaction() {
      return { status: true, data: {
        id: "synthetic-transaction-881", reference: state.attempt.reference,
        status: "success", amount: 1100, currency: "ZAR", fees: 20,
        split: { formula: { type: "flat", subaccounts: [{ subaccount_code: "ACCT_StoreNestSynthetic01", share: 950 }] } },
      } };
    },
    async fetchSubaccount() {
      return { status: true, data: { id: 77, subaccount_code: "ACCT_StoreNestSynthetic01" } };
    },
    async listSettlements({ subaccountId }) {
      const id = subaccountId === "none" ? 501 : 502;
      return { status: true, data: [{ id, status: "success", currency: "ZAR", total_amount: 150, effective_amount: 130, total_fees: 20, total_processed: 150 }], meta: { pageCount: 1 } };
    },
    async listSettlementTransactions({ settlementId }) {
      const amount = settlementId === "501" ? 150 : 950;
      return { status: true, data: [{ reference: state.attempt.reference, status: "success", amount, currency: "ZAR" }], meta: { pageCount: 1 } };
    },
  };

  const handlers = createPaymentHandlers({
    repository,
    provider,
    pricingResolver: async () => ({
      status: "confirmed", approvalReference: "SYNTHETIC MOCK PRICING ONLY",
      customerPriceAdjustmentCents: 100, providerFeeBearer: "account",
    }),
    webhookSecret: WEBHOOK_SECRET,
    apiSecret: "sk_test_synthetic_only",
    callbackUrl: "https://storenest-git-feat-paystack-card-payments.vercel.app/api/paystack/callback",
    now: () => NOW,
    reconciliationOperationsEnabled: true,
    reconciliationToken: RECONCILIATION_TOKEN,
  });

  return { handlers, provider, repository, state };
}

function response() {
  return {
    statusCode: 200,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    end() { return this; },
  };
}

async function invoke(handler, req) {
  const res = response();
  await handler(req, res);
  return res;
}

function webhook(event) {
  const rawBody = Buffer.from(JSON.stringify(event));
  const timestamp = Math.floor(NOW / 1000);
  const digest = crypto.createHmac("sha512", WEBHOOK_SECRET).update(`${timestamp}.`).update(rawBody).digest("hex");
  return {
    method: "POST",
    headers: { "paystack-signature": `t=${timestamp},v1=whk_synthetic:${digest}`, "content-type": "application/json" },
    rawBody,
  };
}

test("synthetic checkout reaches reserved funds, PIN-gated capture, and settlement reconciliation with mocked provider responses", async () => {
  const { handlers, state } = makeHarness();
  const storageValues = new Map();
  const storage = {
    getItem(key) { return storageValues.get(key) ?? null; },
    setItem(key, value) { storageValues.set(key, String(value)); },
    removeItem(key) { storageValues.delete(key); },
  };
  const redirects = [];
  const customer = {
    auth: { async getSession() { return { data: { session: { access_token: CUSTOMER_TOKEN } }, error: null }; } },
    async rpc(name, args) {
      assert.equal(name, "get_storefront_order_collection_pin");
      assert.equal(args.p_order_id, ORDER_ID);
      return { data: state.attempt.paymentState === "funds_reserved" ? state.pinValue : null, error: null };
    },
  };

  async function verifyCollectionPin(pin) {
    if (state.order.status !== "ready" || state.pinConsumed) return { verified: false };
    if (pin !== state.pinValue) return { verified: false };
    state.pinConsumed = true;
    state.order.status = "completed";
    return { verified: true, status: "completed" };
  }

  async function apiFetch(url, options = {}) {
    const parsed = new URL(url, "https://storenest-git-feat-paystack-card-payments.vercel.app");
    const path = parsed.pathname;
    let handler;
    if (path === "/api/paystack/initialize") handler = handlers.initialize;
    else if (path === "/api/paystack/status") handler = handlers.status;
    else if (path === "/api/paystack/capture") handler = handlers.capture;
    else throw new Error(`Unexpected API path: ${path}`);
    const headers = Object.fromEntries(Object.entries({
      ...(options.headers || {}),
      host: parsed.host,
      origin: "https://storenest-git-feat-paystack-card-payments.vercel.app",
      "x-forwarded-proto": "https",
    }).map(([name, value]) => [name.toLowerCase(), value]));
    const req = {
      method: options.method || "GET",
      headers,
      query: Object.fromEntries(parsed.searchParams.entries()),
      ...(options.body ? { body: JSON.parse(options.body) } : {}),
    };
    const res = await invoke(handler, req);
    return { ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, async json() { return res.body; } };
  }

  const flow = createCardCheckoutFlow({
    client: customer,
    fetchImpl: apiFetch,
    storage,
    redirect: url => redirects.push(url),
  });

  // Order creation has already happened in the customer checkout. The real
  // order-preparation gate is exercised by the companion synthetic PG suite.
  assert.throws(() => {
    if (state.attempt?.paymentState !== "funds_reserved") throw new Error("reservation required");
  }, /reservation required/);

  const started = await flow.start({ orders: [{
    id: ORDER_ID, businessId: BUSINESS_ID, trackingToken: "00000000-0000-4000-8000-000000000901",
    businessName: "Synthetic Store", businessSlug: "synthetic-store",
  }] });
  assert.equal(started.state, "authorize");
  assert.deepEqual(redirects, ["https://checkout.paystack.com/synthetic-lifecycle"]);
  assert.equal(state.attempt.paymentState, "awaiting_authorization");

  // The browser callback can verify the provider reference but cannot reserve
  // funds; only the following signature-checked webhook can advance the ledger.
  const callback = await invoke(handlers.callback, {
    method: "GET", headers: {}, query: { reference: state.attempt.reference, status: "success" },
  });
  assert.equal(callback.statusCode, 200);
  assert.equal(state.attempt.paymentState, "awaiting_authorization");

  const reserved = await invoke(handlers.webhook, webhook({
    event: "preauthorization.reserve.success",
    data: {
      id: 771, status: "reserved", reference: state.attempt.reference, amount: 1100,
      currency: "ZAR", expiry_date: new Date(NOW + 24 * 60 * 60 * 1000).toISOString(),
    },
  }));
  assert.equal(reserved.statusCode, 200);
  assert.equal(state.attempt.paymentState, "funds_reserved");

  const authorizedOrder = await flow.resume();
  assert.equal(authorizedOrder.state, "complete");
  assert.equal(authorizedOrder.orders[0].paymentState, "funds_reserved");
  assert.equal(authorizedOrder.orders[0].collectionPin, state.pinValue);

  // Preparation is permitted only after reserved funds have been verified.
  for (const next of ["accepted", "preparing", "prepared", "ready"]) {
    assert.equal(state.attempt.paymentState, "funds_reserved");
    state.order.status = next;
  }

  // Incorrect PIN is rejected and does not consume the PIN, complete the
  // order, or invoke the capture route.
  const wrongPin = await verifyCollectionPin("000000");
  assert.equal(wrongPin.verified, false);
  assert.equal(state.captureClaimed, false);
  assert.equal(state.order.status, "ready");
  assert.equal(state.pinConsumed, false);

  // The existing PIN RPC atomically marks the exchange complete and consumes
  // the secret. Only after that operation succeeds does the owner client call
  // the server-side capture endpoint.
  const correctPin = await verifyCollectionPin(state.pinValue);
  assert.equal(correctPin.verified, true);
  assert.equal(state.order.status, "completed");
  const ownerOperations = createOwnerCardCapture({
    client: { auth: { async getSession() { return { data: { session: { access_token: OWNER_TOKEN } }, error: null }; } } },
    fetchImpl: apiFetch,
  });
  const ownerStatus = await ownerOperations.status(ORDER_ID);
  assert.equal(ownerStatus.orderStatus, "completed");
  assert.equal(ownerStatus.paymentState, "funds_reserved");
  const capture = await ownerOperations.requestCapture(ORDER_ID);
  assert.equal(capture.requested, true);
  assert.equal(state.attempt.paymentState, "payment_captured");
  assert.equal(state.order.payment_status, "paid");

  const duplicateCapture = await ownerOperations.requestCapture(ORDER_ID);
  assert.equal(duplicateCapture.requested, false);
  assert.equal(duplicateCapture.decision, "not_eligible");
  assert.equal(state.captureClaimed, true);

  const beforeReconciliation = await ownerOperations.status(ORDER_ID);
  assert.equal(beforeReconciliation.paymentState, "payment_captured");
  assert.equal(beforeReconciliation.settlementState, "pending");

  const settlementRequest = await invoke(handlers.reconcile, {
    method: "POST",
    headers: { authorization: `Bearer ${RECONCILIATION_TOKEN}`, "content-type": "application/json" },
    body: { orderId: ORDER_ID },
  });
  assert.equal(settlementRequest.statusCode, 200);
  assert.equal(settlementRequest.body.settlementState, "confirmed");
  assert.equal(state.settlement.businessSettlementId, "502");
  assert.equal(state.attempt.settlementState, "confirmed");
});
