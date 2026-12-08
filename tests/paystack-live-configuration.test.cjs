"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { assertLiveConfiguration } = require("../server/paystack/live-configuration.cjs");
const { getPaymentAccess } = require("../server/paystack/mode.cjs");
const { createPaymentRuntime } = require("../server/paystack/runtime.cjs");

function liveConfig(changes = {}) {
  return {
    VERCEL_ENV: "production",
    VERCEL_GIT_COMMIT_REF: "main",
    PAYSTACK_PAYMENT_MODE: "live",
    PAYSTACK_TEST_MODE: "false",
    PAYSTACK_LIVE_SECRET_KEY: "sk_live_synthetic_only",
    PAYSTACK_LIVE_WEBHOOK_SECRET: "whsec_synthetic_only",
    PAYSTACK_LIVE_PREAUTHORIZATION_APPROVAL_REFERENCE: "synthetic_approval",
    STORENEST_LIVE_PAYMENT_SUPABASE_URL: "https://cypbjzbagezdelmemuhb.supabase.co",
    STORENEST_LIVE_PAYMENT_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic_only",
    STORENEST_LIVE_PAYMENT_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_synthetic_only",
    ...changes
  };
}

test("valid live configuration review returns only nonsecret metadata", () => {
  assert.deepEqual(assertLiveConfiguration(liveConfig()), {
    environment: "production", projectRef: "cypbjzbagezdelmemuhb"
  });
});

test("live config rejects test and preview environments or missing credentials", () => {
  for (const change of [
    { VERCEL_ENV: "preview" }, { VERCEL_GIT_COMMIT_REF: "feature" },
    { PAYSTACK_PAYMENT_MODE: "disabled" }, { PAYSTACK_TEST_MODE: "true" },
    { PAYSTACK_LIVE_SECRET_KEY: "sk_test_wrong" },
    { PAYSTACK_LIVE_WEBHOOK_SECRET: "not_a_signing_secret" },
    { PAYSTACK_LIVE_PREAUTHORIZATION_APPROVAL_REFERENCE: "" },
    { STORENEST_LIVE_PAYMENT_SUPABASE_URL: "https://dkslrhxristaoenngegx.supabase.co" },
    { STORENEST_LIVE_PAYMENT_SUPABASE_SERVICE_ROLE_KEY: undefined },
    { STORENEST_LIVE_PAYMENT_SUPABASE_PUBLISHABLE_KEY: undefined },
  ]) assert.throws(() => assertLiveConfiguration(liveConfig(change)));
});

test("configuration readiness never activates the real payment runtime", () => {
  const env = liveConfig();
  assertLiveConfiguration(env);
  assert.deepEqual(getPaymentAccess(env), { mode: "live", allowed: false });
  assert.throws(() => createPaymentRuntime({ env, fetchImpl() {
    assert.fail("no payment/network call permitted");
  }}), /disabled/);
});
