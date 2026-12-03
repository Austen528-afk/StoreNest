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

test("provider verification logs only safe error categories", async (t) => {
  const { createPaystackTestClient } = require("../server/paystack/client.cjs");
  const warning = t.mock.method(console, "warn", () => {});
  const env = {
    PAYSTACK_TEST_MODE: "true", PAYSTACK_SECRET_KEY: "sk_test_fixture",
    PAYSTACK_PREAUTHORIZATION_APPROVAL_REFERENCE: "fixture",
    VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feat/paystack-card-payments",
  };
  const client = createPaystackTestClient({ env, fetchImpl: async () =>
    Response.json({status: false, message: "Transaction reference not found: private fixture text"}, {status: 404}) });
  await assert.rejects(client.verifyPreauthorization({reference: "fixture-reference"}), /Paystack request failed/);
  assert.deepEqual(warning.mock.calls[0].arguments, ["Paystack Test Mode response", {
    operation: "verify", httpStatus: 404, reason: "reference_not_found",
  }]);
});
