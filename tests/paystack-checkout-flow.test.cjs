"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createCardCheckoutFlow, STORAGE_KEY } = require("../payments/paystack-checkout-flow.js");

const ID1 = "00000000-0000-4000-8000-000000000101";
const ID2 = "00000000-0000-4000-8000-000000000102";
const BIZ1 = "00000000-0000-4000-8000-000000000201";
const BIZ2 = "00000000-0000-4000-8000-000000000202";
const TOKEN1 = "00000000-0000-4000-8000-000000000301";
const TOKEN2 = "00000000-0000-4000-8000-000000000302";

function memoryStorage() {
  const values = new Map();
  return {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
}

function orders() {
  return [
    { id: ID1, trackingToken: TOKEN1, businessId: BIZ1, businessName: "One Store", businessSlug: "one-store" },
    { id: ID2, trackingToken: TOKEN2, businessId: BIZ2, businessName: "Two Store", businessSlug: "two-store" },
  ];
}

function sessionClient({ pinCalls = [], pins = {} } = {}) {
  return {
    auth: { async getSession() { return { data: { session: { access_token: "synthetic-access-token-value" } }, error: null }; } },
    async rpc(name, args) {
      pinCalls.push([name, args]);
      return { data: pins[args.p_order_id] || null, error: null };
    },
  };
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, async json() { return body; } };
}

test("multi-business card checkout initializes one independent authorization at a time", async () => {
  const storage = memoryStorage(), calls = [], redirects = [], pinCalls = [];
  const flow = createCardCheckoutFlow({
    client: sessionClient({ pinCalls }), storage, redirect: url => redirects.push(url),
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return jsonResponse(201, {
        orderId: ID1, reference: "sn-test-reference-0001", paymentState: "awaiting_authorization",
        authorizationUrl: "https://checkout.paystack.com/synthetic-one",
      });
    },
  });

  const result = await flow.start({ orders: orders(), context: { multiStore: true, selectedBasketIdentities: ["basket:a", "basket:b"] } });
  assert.equal(result.state, "authorize");
  assert.deepEqual(redirects, ["https://checkout.paystack.com/synthetic-one"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/paystack/initialize");
  assert.equal(calls[0].options.headers.Authorization, "Bearer synthetic-access-token-value");
  assert.deepEqual(JSON.parse(calls[0].options.body), { orderId: ID1 });
  assert.equal(pinCalls.length, 0);
  const pending = JSON.parse(storage.getItem(STORAGE_KEY));
  assert.deepEqual(pending.orders.map(order => order.state), ["awaiting_authorization", "queued"]);
  assert.deepEqual(pending.context.selectedBasketIdentities, ["basket:a", "basket:b"]);
});

test("PINs are retrieved only after each independent order has verified reserved funds", async () => {
  const storage = memoryStorage(), redirects = [], calls = [], pinCalls = [];
  let currentStates = { [ID1]: "funds_reserved", [ID2]: "funds_reserved" };
  let initCount = 0;
  const client = sessionClient({ pinCalls, pins: { [ID1]: "123456", [ID2]: "654321" } });
  const flow = createCardCheckoutFlow({
    client, storage, redirect: url => redirects.push(url),
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.startsWith("/api/paystack/status?")) {
        const id = new URL(url, "https://storenest.test").searchParams.get("orderId");
        return jsonResponse(200, { orderId: id, paymentMethod: "card", paymentState: currentStates[id], settlementState: "not_started" });
      }
      initCount++;
      const id = initCount === 1 ? ID1 : ID2;
      return jsonResponse(201, { orderId: id, reference: `sn-test-reference-${initCount}`, paymentState: "awaiting_authorization", authorizationUrl: `https://checkout.paystack.com/synthetic-${initCount}` });
    },
  });

  await flow.start({ orders: orders(), context: { multiStore: true } });
  assert.equal(pinCalls.length, 0);
  const firstReturn = await flow.resume();
  assert.equal(firstReturn.state, "authorize");
  assert.equal(pinCalls.length, 0);
  assert.equal(redirects.at(-1), "https://checkout.paystack.com/synthetic-2");

  const secondReturn = await flow.resume();
  assert.equal(secondReturn.state, "complete");
  assert.deepEqual(secondReturn.orders.map(order => order.paymentState), ["funds_reserved", "funds_reserved"]);
  assert.deepEqual(secondReturn.orders.map(order => order.collectionPin), ["123456", "654321"]);
  assert.equal(pinCalls.length, 2);
  assert.deepEqual(pinCalls.map(([name]) => name), ["get_storefront_order_collection_pin", "get_storefront_order_collection_pin"]);
  assert.equal(storage.getItem(STORAGE_KEY), null);
  assert.equal(calls.filter(call => call.url === "/api/paystack/capture").length, 0);
});

test("failed authorization moves to the next business without exposing a PIN", async () => {
  const storage = memoryStorage(), redirects = [], pinCalls = [];
  const client = sessionClient({ pinCalls, pins: { [ID2]: "654321" } });
  let initCount = 0;
  const flow = createCardCheckoutFlow({
    client, storage, redirect: url => redirects.push(url),
    fetchImpl: async (url, options) => {
      if (url.startsWith("/api/paystack/status?")) {
        const id = new URL(url, "https://storenest.test").searchParams.get("orderId");
        return jsonResponse(200, { orderId: id, paymentState: id === ID1 ? "payment_failed" : "funds_reserved" });
      }
      initCount++;
      const id = initCount === 1 ? ID1 : ID2;
      return jsonResponse(201, { orderId: id, reference: `sn-failed-ref-${initCount}`, paymentState: "awaiting_authorization", authorizationUrl: `https://checkout.paystack.com/synthetic-failed-${initCount}` });
    },
  });
  await flow.start({ orders: orders() });
  const next = await flow.resume();
  assert.equal(next.state, "authorize");
  assert.equal(redirects.at(-1), "https://checkout.paystack.com/synthetic-failed-2");
  assert.equal(pinCalls.length, 0);

  const complete = await flow.resume();
  assert.equal(complete.state, "complete");
  assert.equal(complete.orders[0].paymentState, "payment_failed");
  assert.equal(complete.orders[0].collectionPin, "");
  assert.equal(complete.orders[1].paymentState, "funds_reserved");
  assert.deepEqual(pinCalls.map(([, args]) => args.p_order_id), [ID2]);
});

test("authorization initialization rejects untrusted URLs and duplicate checkout creation", async () => {
  const storage = memoryStorage();
  const flow = createCardCheckoutFlow({
    client: sessionClient(), storage, redirect() {},
    fetchImpl: async () => jsonResponse(201, { orderId: ID1, paymentState: "awaiting_authorization", authorizationUrl: "https://attacker.example/pay" }),
  });
  await assert.rejects(flow.start({ orders: [orders()[0]] }), /response is invalid/);
  assert.equal(flow.hasPending(), true);
  await assert.rejects(flow.start({ orders: [orders()[0]] }), /already pending/);
});
