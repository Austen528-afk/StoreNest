"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

test("payment Preview service worker bypasses all caches and fails offline without a fallback page", async () => {
  const handlers = {};
  const cacheCalls = [];
  let skipWaiting = false;
  const context = {
    URL,
    Request,
    Response,
    Promise,
    self: {
      location: { hostname: "storenest-git-feat-paystack-card-payments-preview.vercel.app", origin: "https://storenest-git-feat-paystack-card-payments-preview.vercel.app" },
      addEventListener(name, handler) { handlers[name] = handler; },
      skipWaiting() { skipWaiting = true; },
      clients: { claim: async () => {}, matchAll: async () => [], openWindow: async () => {} },
    },
    caches: {
      open: async name => { cacheCalls.push(["open", name]); return { addAll: async () => {} }; },
      keys: async () => { cacheCalls.push(["keys"]); return ["storenest-shell-v71"]; },
      delete: async name => { cacheCalls.push(["delete", name]); return true; },
      match: async () => { cacheCalls.push(["match"]); return null; },
    },
    fetch: async request => {
      assert.equal(request.cache, "no-store");
      throw new Error("offline");
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, "sw.js"), "utf8"), context);

  let installPromise;
  handlers.install({ waitUntil(promise) { installPromise = promise; } });
  await installPromise;
  assert.equal(skipWaiting, true);
  assert.equal(cacheCalls.some(([name]) => name === "open"), false);

  let responsePromise;
  handlers.fetch({
    request: new Request("https://storenest-git-feat-paystack-card-payments-preview.vercel.app/api/storefront-config"),
    respondWith(promise) { responsePromise = promise; },
  });
  const response = await responsePromise;
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(cacheCalls.some(([name]) => name === "match" || name === "open"), false);
});

test("legacy diagnostic pages use deployment-scoped database configuration", () => {
  const hq = fs.readFileSync(path.join(root, "hq-messaging-preview.html"), "utf8");
  const r2 = fs.readFileSync(path.join(root, "r2-preview-test.html"), "utf8");
  assert.doesNotMatch(hq, /cypbjzbagezdelmemuhb\.supabase\.co|sb_publishable_8W8zyYtggQMWoFlnxrzoVA_BUKjQ9va/);
  assert.doesNotMatch(r2, /cypbjzbagezdelmemuhb\.supabase\.co|sb_publishable_8W8zyYtggQMWoFlnxrzoVA_BUKjQ9va/);
  assert.match(hq, /StoreNestSupabaseRuntime/);
  assert.match(r2, /StoreNestSupabaseRuntime/);
});

test("provider rejection logs preserve validation detail without exposing account data", async (t) => {
  const { createPaystackTestClient } = require("../server/paystack/client.cjs");
  const warning = t.mock.method(console, "warn", () => {});
  const env = {
    PAYSTACK_TEST_MODE: "true", PAYSTACK_SECRET_KEY: "sk_test_fixture",
    PAYSTACK_PREAUTHORIZATION_APPROVAL_REFERENCE: "fixture",
    PAYSTACK_PRICING_POLICY_STATUS: "confirmed", PAYSTACK_PRICING_POLICY_REFERENCE: "test-policy",
    PAYSTACK_PREAUTH_FEE_BEARER: "account",
    VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feat/paystack-card-payments",
  };
  const cases = [
    { status: 404, message: "Transaction reference not found: private fixture text",
      reason: "reference_not_found", providerMessage: "transaction reference not found", providerCode: null },
    { status: 400, message: "Email Address is required", code: "missing_params",
      reason: "provider_rejected", providerMessage: "email address is required", providerCode: "missing_params" },
    { status: 400, message: "Invalid email address supplied. Ada Smith ada@example.test 4111111111111111 sk_test_private\nBearer private",
      code: "private_token", reason: "split_rejected", providerMessage: "invalid email address supplied [redacted]",
      providerCode: "[redacted]" },
    { status: 400, message: { email: "private@example.test" }, code: { token: "private" },
      reason: "provider_rejected", providerMessage: null, providerCode: "[redacted]" },
  ];
  for (const sample of cases) {
    const { status, message, code, reason, providerMessage, providerCode } = sample;
    const client = createPaystackTestClient({ env, fetchImpl: async () =>
      Response.json({ status: false, message, code, meta: { nextStep: "private" } }, { status }) });
    const operation = status === 404 ? "verify" : "initialize";
    const request = operation === "verify" ? client.verifyPreauthorization({ reference: "fixture-reference" })
      : client.initializePreauthorization({
        reference: "fixture-reference", amount: 10000, currency: "ZAR", expire_action: "release",
        expire_after_days: 5, bearer: "account",
        split: { type: "flat", currency: "ZAR", bearer_type: "account",
          subaccounts: [{ subaccount: "ACCT_Fixture", share: 9500 }] },
        metadata: { goods_subtotal_cents: 10000, approved_customer_price_adjustment_cents: 0,
          expected_platform_gross_share_cents: 500, storenest_commission_and_recovery_cents: 500,
          pricing_approval_reference: "test-policy" },
      });
    await assert.rejects(request,
      { message: `Paystack request failed (${status})` });
    assert.deepEqual(warning.mock.calls.at(-1).arguments, ["Paystack Test Mode response", {
      operation, httpStatus: status, reason, providerMessage, providerCode,
    }]);
  }
});
