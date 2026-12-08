"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { verifyLivePaystackWebhook } = require("../server/paystack/live-webhook.cjs");
const { getPaymentAccess } = require("../server/paystack/mode.cjs");

// Non-functional example value. Not a Paystack credential.
const exampleKey = "sk_live_example_only_not_a_real_credential";
const env = Object.freeze({
  VERCEL_ENV: "production",
  VERCEL_GIT_COMMIT_REF: "main",
  PAYSTACK_PAYMENT_MODE: "live",
  PAYSTACK_TEST_MODE: "false",
  PAYSTACK_LIVE_SECRET_KEY: exampleKey,
});
const body = Buffer.from('{"event":"preauthorization.reserve.success","data":{"reference":"example"}}');
const signature = crypto.createHmac("sha512", exampleKey).update(body).digest("hex");

test("valid raw-byte HMAC-SHA512 is accepted without dispatching payments", () => {
  assert.equal(verifyLivePaystackWebhook({ rawBody: body, signature, env }), true);
  assert.deepEqual(getPaymentAccess(env), { mode: "live", allowed: false });
});

test("altered body, invalid signature and disabled settings are rejected", () => {
  assert.equal(verifyLivePaystackWebhook({ rawBody: Buffer.from("{}"), signature, env }), false);
  assert.equal(verifyLivePaystackWebhook({ rawBody: body, signature: "invalid", env }), false);
  assert.equal(verifyLivePaystackWebhook({ rawBody: body, signature, env: { ...env, PAYSTACK_PAYMENT_MODE: "disabled" } }), false);
  assert.equal(verifyLivePaystackWebhook({ rawBody: body, signature, env: { ...env, VERCEL_ENV: "preview" } }), false);
  assert.equal(verifyLivePaystackWebhook({ rawBody: body, signature, env: { ...env, PAYSTACK_TEST_MODE: "true" } }), false);
});
