"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createOzowClient } = require("../server/ozow/one-api-client.cjs");

const valid = {
  amountCents: 1000,
  merchantReference: "SN-ORDER-1",
  idempotencyKey: "SN_order_12345678",
  returnUrl: "https://preview.example.test/order",
  expireAt: "2035-12-31T23:59:59Z"
};

test("token and payment requests match One API and stay server-side", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, ...options });
    return { ok: true, json: async () => calls.length === 1
      ? { access_token: "private-token" }
      : { id: "payment-uuid", redirectUrl: "https://pay.ozow.com/continue", status: "Created" }
    };
  };
  const api = createOzowClient({
    clientId: "client-id",
    clientSecret: "top-secret",
    siteCode: "SITE-001",
    fetchImpl
  });
  const result = await api.createPayment(valid);
  assert.equal(result.paymentId, "payment-uuid");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://one.ozow.com/v1/token");
  assert.equal(calls[0].headers["Content-Type"], "application/x-www-form-urlencoded");
  assert.equal(new URLSearchParams(calls[0].body).get("grant_type"), "client_credentials");
  assert.equal(calls[1].url, "https://one.ozow.com/v1/payments");
  assert.equal(calls[1].headers.Authorization, "Bearer private-token");
  assert.equal(calls[1].headers["Idempotency-Key"], valid.idempotencyKey);
  assert.deepEqual(JSON.parse(calls[1].body), {
    siteCode: "SITE-001", region: "ZA",
    amount: { currency: "ZAR", value: 10 },
    merchantReference: "SN-ORDER-1",
    returnUrl: valid.returnUrl,
    expireAt: valid.expireAt
  });
  assert.equal(JSON.stringify(result).includes("top-secret"), false);
});

test("invalid amounts and missing idempotency keys block any network calls", async () => {
  let count = 0;
  const api = createOzowClient({
    clientId: "id", clientSecret: "secret", siteCode: "SITE-001",
    fetchImpl: async () => { count++; throw new Error("unexpected request"); }
  });
  await assert.rejects(api.createPayment({ ...valid, amountCents: 0 }), /Invalid amount/);
  await assert.rejects(api.createPayment({ ...valid, idempotencyKey: "" }), /idempotency/);
  assert.equal(count, 0);
});

test("rejects untrusted checkout URLs", async () => {
  let count = 0;
  const api = createOzowClient({
    clientId: "id", clientSecret: "secret", siteCode: "SITE-001",
    fetchImpl: async () => ({ ok: true, json: async () => ++count === 1
      ? { access_token: "token" }
      : { id: "uuid", redirectUrl: "http://invalid.example" } })
  });
  await assert.rejects(api.createPayment(valid), /untrusted/);
});

test("rejects HTTPS checkout URL outside Ozow domain", async () => {
  let count = 0;
  const api = createOzowClient({
    clientId: "id", clientSecret: "secret", siteCode: "SITE-001",
    fetchImpl: async () => ({ ok: true, json: async () => ++count === 1
      ? { access_token: "token" }
      : { id: "uuid", redirectUrl: "https://phishing.example/checkout" } })
  });
  await assert.rejects(api.createPayment(valid), /untrusted/);
});


test("staging uses only staging endpoints", async () => {
  const calls = [];
  const api = createOzowClient({
    environment: "staging", clientId: "id", clientSecret: "secret", siteCode: "SITE-001",
    fetchImpl: async (url) => {
      calls.push(url);
      return { ok: true, json: async () => calls.length === 1
        ? { access_token: "token" }
        : { id: "test-uuid", redirectUrl: "https://pay.ozow.com/test" } };
    }
  });
  await api.createPayment(valid);
  assert.deepEqual(calls, [
    "https://stagingone.ozow.com/v1/token",
    "https://stagingone.ozow.com/v1/payments"
  ]);
});

test("provider errors do not expose response bodies or credentials", async () => {
  const api = createOzowClient({
    clientId: "id", clientSecret: "secret-value", siteCode: "SITE-001",
    fetchImpl: async () => ({ ok: false, status: 401 })
  });
  await assert.rejects(api.createPayment(valid), err => {
    assert.match(err.message, /HTTP 401/);
    assert.equal(err.message.includes("secret-value"), false);
    return true;
  });
});
