"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createOwnerCardCapture } = require("../payments/paystack-owner-capture.js");

const ORDER_ID = "00000000-0000-4000-8000-000000000401";
const TOKEN = "synthetic-business-owner-token-123456";

function client({ token = TOKEN, error = null } = {}) {
  return { auth: { async getSession() { return { data: { session: token ? { access_token: token } : null }, error }; } } };
}

function response(status, body) {
  return { status, ok: status >= 200 && status < 300, async json() { return body; } };
}

test("owner capture uses the authenticated same-origin endpoint and sends only an order id", async () => {
  const calls = [];
  const api = createOwnerCardCapture({
    client: client(),
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return response(202, { orderId: ORDER_ID, requested: true, providerStatus: "ongoing", settlementStatus: "pending_reconciliation" });
    },
  });

  const result = await api.requestCapture(ORDER_ID);
  assert.deepEqual(result, { orderId: ORDER_ID, requested: true, decision: null, providerStatus: "ongoing", settlementStatus: "pending_reconciliation" });
  assert.equal(calls[0].url, "/api/paystack/capture");
  assert.equal(calls[0].options.credentials, "same-origin");
  assert.equal(calls[0].options.cache, "no-store");
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(JSON.parse(calls[0].options.body), { orderId: ORDER_ID });
  assert.doesNotMatch(calls[0].options.body, /pin/i);
});

test("duplicate capture claim is exposed as an idempotent status outcome", async () => {
  const api = createOwnerCardCapture({
    client: client(),
    fetchImpl: async () => response(409, { orderId: ORDER_ID, requested: false, decision: "duplicate" }),
  });
  assert.deepEqual(await api.requestCapture(ORDER_ID), {
    orderId: ORDER_ID, requested: false, decision: "duplicate", providerStatus: null, settlementStatus: null,
  });
});

test("owner status endpoint returns only minimal payment and settlement states", async () => {
  const calls = [];
  const api = createOwnerCardCapture({
    client: client(),
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return response(200, { orderId: ORDER_ID, paymentMethod: "card", orderStatus: "completed", paymentState: "payment_captured", settlementState: "pending" });
    },
  });
  assert.deepEqual(await api.status(ORDER_ID), {
    orderId: ORDER_ID, orderStatus: "completed", paymentState: "payment_captured", settlementState: "pending",
  });
  assert.equal(calls[0].url, `/api/paystack/status?orderId=${ORDER_ID}`);
  assert.equal(calls[0].options.method, "GET");
});

test("no session or invalid order id fails before any capture request", async () => {
  let calls = 0;
  const api = createOwnerCardCapture({ client: client({ token: null }), fetchImpl: async () => { calls++; } });
  await assert.rejects(api.requestCapture(ORDER_ID), /Sign in again/);
  await assert.rejects(api.status("not-an-order-id"), /Invalid card order id/);
  assert.equal(calls, 0);
});

test("unconfirmed payment responses fail safely without leaking provider response details", async () => {
  const api = createOwnerCardCapture({
    client: client(),
    fetchImpl: async () => response(503, { error: "payment_preview_not_configured", detail: "secret-value" }),
  });
  await assert.rejects(api.requestCapture(ORDER_ID), error => {
    assert.equal(error.message, "Card payment operation is unavailable or remains unconfirmed.");
    assert.doesNotMatch(error.message, /secret-value/);
    return true;
  });
});
