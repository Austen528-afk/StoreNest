"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const {
  resolveStorefrontConfig,
  storefrontConfigHandler,
} = require("../server/paystack/storefront-config.cjs");

const TEST_ENV = {
  VERCEL_ENV: "preview",
  VERCEL_GIT_COMMIT_REF: "feat/paystack-card-payments",
  STORENEST_PAYMENT_SUPABASE_URL: "https://dkslrhxristaoenngegx.supabase.co",
  STORENEST_PAYMENT_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_isolated_test_key_123456",
};

function response() {
  const headers = {};
  return {
    headers,
    statusCode: 200,
    setHeader(name, value) { headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test("payment Preview receives only its exact isolated Supabase project config", () => {
  assert.deepEqual(resolveStorefrontConfig(TEST_ENV), {
    url: "https://dkslrhxristaoenngegx.supabase.co",
    publishableKey: "sb_publishable_isolated_test_key_123456",
    environment: "payment-preview",
    paystackEnabled: false,
  });
  assert.throws(() => resolveStorefrontConfig({ ...TEST_ENV, STORENEST_PAYMENT_SUPABASE_URL: "https://cypbjzbagezdelmemuhb.supabase.co" }), /does not match/);
  assert.throws(() => resolveStorefrontConfig({ ...TEST_ENV, STORENEST_PAYMENT_SUPABASE_PUBLISHABLE_KEY: "sb_secret_private_123456" }), /publishable key/);
  assert.throws(() => resolveStorefrontConfig({ ...TEST_ENV, VERCEL_GIT_COMMIT_REF: "feat/app-preload-optimization" }), /disabled/);
});

test("production config is isolated to production runtime and Preview handlers fail closed", () => {
  const production = resolveStorefrontConfig({ VERCEL_ENV: "production" });
  assert.equal(new URL(production.url).hostname, "cypbjzbagezdelmemuhb.supabase.co");
  assert.equal(production.environment, "production");
  assert.equal(production.paystackEnabled, false);

  const handler = storefrontConfigHandler({ env: { ...TEST_ENV, STORENEST_PAYMENT_SUPABASE_URL: undefined } });
  const failed = response();
  handler({ method: "GET" }, failed);
  assert.equal(failed.statusCode, 503);
  assert.deepEqual(failed.body, { error: "storefront_config_unavailable" });
  assert.equal(failed.headers["Cache-Control"], "no-store, max-age=0");

  const wrongMethod = response();
  handler({ method: "POST" }, wrongMethod);
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(wrongMethod.headers.Allow, "GET");
});

test("integration Preview rejects production database response in customer and owner auth", () => {
  const root = path.join(__dirname, "..");
  const customer = fs.readFileSync(path.join(root, "customer-auth.js"), "utf8");
  const owner = fs.readFileSync(path.join(root, "business-owner.html"), "utf8");
  assert.match(customer, /config\?\.environment === "payment-preview"/);
  assert.match(customer, /config\?\.url === "https:\/\/dkslrhxristaoenngegx\.supabase\.co"/);
  assert.match(owner, /config\?\.environment==="payment-preview"/);
  assert.match(owner, /config\.url==="https:\/\/dkslrhxristaoenngegx\.supabase\.co"/);
  assert.match(customer, /if \(!response\.ok\) throw new Error/);
  assert.match(owner, /if\(!response\.ok\)throw new Error/);
});

test("EFT branch can use only the isolated checkout database with card payments disabled", () => {
  const env = { ...TEST_ENV, VERCEL_GIT_COMMIT_REF: "feat/eft-realtime-detection" };
  assert.equal(resolveStorefrontConfig(env).paystackEnabled, false);
  assert.throws(() => resolveStorefrontConfig({ ...env, STORENEST_PAYMENT_SUPABASE_URL:
    "https://cypbjzbagezdelmemuhb.supabase.co" }), /does not match/);
});
