"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { verifyLivePaystackWebhook } = require("../server/paystack/live-webhook.cjs");
const { getPaymentAccess } = require("../server/paystack/mode.cjs");

// Synthetic strings only, never real credentials.
const exampleKey = ["sk", "live", "synthetic_only_for_tests"].join("_");
const signingSecret = ["whsec", "synthetic_only_for_tests"].join("_");
const env = Object.freeze({
  VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main",
  PAYSTACK_PAYMENT_MODE: "live", PAYSTACK_TEST_MODE: "false",
  PAYSTACK_LIVE_SECRET_KEY: exampleKey,
  PAYSTACK_LIVE_WEBHOOK_SECRET: signingSecret
});
const rawBody = Buffer.from('{"event":"preauthorization.reserve.success","data":{"reference":"example"}}');
const ts = 1796748000;
const legacySig = crypto.createHmac("sha512", exampleKey).update(rawBody).digest("hex");
const currentSig = crypto.createHmac("sha512", signingSecret)
  .update(String(ts) + ".").update(rawBody).digest("hex");

test("legacy raw-body signature passes without enabling payments", () => {
  assert.equal(verifyLivePaystackWebhook({ rawBody, legacySignature: legacySig, env }), true);
  assert.deepEqual(getPaymentAccess(env), { mode: "live", allowed: false });
});

test("timestamped signature passes when valid", () => {
  const signature = `t=${ts},v1=shsec_abc:${currentSig}`;
  assert.equal(verifyLivePaystackWebhook({ rawBody, signature, env, nowSeconds: ts }), true);
  assert.equal(verifyLivePaystackWebhook({ rawBody, signature, env, nowSeconds: ts + 301 }), false);
});

test("tampering and invalid mode reject both formats", () => {
  const signature = `t=${ts},v1=shsec_abc:${currentSig}`;
  assert.equal(verifyLivePaystackWebhook({ rawBody: Buffer.from("{}"), signature, env, nowSeconds: ts }), false);
  assert.equal(verifyLivePaystackWebhook({ rawBody, signature: "invalid", legacySignature: legacySig, env, nowSeconds: ts }), false);
  assert.equal(verifyLivePaystackWebhook({ rawBody, signature, env: { ...env, PAYSTACK_PAYMENT_MODE: "disabled" }, nowSeconds: ts }), false);
  assert.equal(verifyLivePaystackWebhook({ rawBody, legacySignature: legacySig, env: { ...env, VERCEL_ENV: "preview" } }), false);
});
