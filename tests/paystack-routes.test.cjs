"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const test = require("node:test");
const { createPaystackRouter, METHODS } = require("../server/paystack/router.cjs");

const ROOT = path.join(__dirname, "..");
const PAYMENT_OPERATIONS = ["initialize", "callback", "webhook", "capture", "release", "status", "reconcile"];
const EXPECTED_OPERATIONS = [...PAYMENT_OPERATIONS, "storefront-config"];
const TEST_PAYMENT_ENV=Object.freeze({
  PAYSTACK_PAYMENT_MODE:"test", PAYSTACK_TEST_MODE:"true", PAYSTACK_SECRET_KEY:"sk_test_synthetic_only",
  VERCEL_ENV:"preview", VERCEL_GIT_COMMIT_REF:"feat/paystack-main-integration",
  PAYSTACK_PREAUTHORIZATION_APPROVAL_REFERENCE:"synthetic_approval",
  STORENEST_PAYMENT_SUPABASE_URL:"https://dkslrhxristaoenngegx.supabase.co",
  STORENEST_PAYMENT_SUPABASE_PUBLISHABLE_KEY:"sb_publishable_synthetic_test_only",
  STORENEST_PAYMENT_SUPABASE_SERVICE_ROLE_KEY:"sb_secret_synthetic_test_only",
});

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

test("Vercel rewrites expose all seven payment paths through one serverless function", () => {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8"));
  const routes = config.rewrites.filter(route => route.source.startsWith("/api/paystack/"));
  assert.deepEqual(routes.map(route => route.source.split("/").at(-1)), PAYMENT_OPERATIONS);
  assert.deepEqual(routes.map(route => new URL(route.destination, "https://storenest.test").searchParams.get("operation")), PAYMENT_OPERATIONS);
  const configRoute = config.rewrites.find(route => route.source === "/api/storefront-config");
  assert.equal(new URL(configRoute.destination, "https://storenest.test").searchParams.get("operation"), "storefront-config");
  assert.equal(fs.existsSync(path.join(ROOT, "api/paystack.js")), true);
  for (const operation of EXPECTED_OPERATIONS) {
    assert.equal(fs.existsSync(path.join(ROOT, "api/paystack", `${operation}.js`)), false);
  }
});

test("router dispatches each allowed operation and preserves the original query", async () => {
  const calls = [];
  const handlers = Object.fromEntries(EXPECTED_OPERATIONS.map(operation => [operation, async (req, res) => {
    calls.push({ operation, query: req.query });
    return res.status(200).json({ operation });
  }]));
  const router = createPaystackRouter({ handlers, env:TEST_PAYMENT_ENV });

  for (const operation of EXPECTED_OPERATIONS) {
    const res = response();
    const query = { operation, reference: "sn-reference-1234", orderId: "order-123" };
    await router({ method: METHODS[operation], query, headers: {} }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.operation, operation);
  }
  assert.deepEqual(calls.map(call => call.operation), EXPECTED_OPERATIONS);
  assert.equal(calls[1].query.reference, "sn-reference-1234");
  assert.equal(calls[5].query.orderId, "order-123");
});

test("router rejects unknown, repeated, and malformed operation selectors", async () => {
  const router = createPaystackRouter({ handlers: Object.fromEntries(EXPECTED_OPERATIONS.map(name => [name, async () => assert.fail("unexpected dispatch")])), env:TEST_PAYMENT_ENV });
  for (const operation of ["unknown", ["initialize", "capture"], undefined]) {
    const res = response();
    await router({ method: "POST", query: { operation }, headers: {} }, res);
    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.body, { error: "payment_route_not_found" });
  }
});

test("router parses bounded JSON for payment operations but leaves webhook bytes untouched", async () => {
  let parsedBody;
  let webhookBytes;
  const handlers = Object.fromEntries(EXPECTED_OPERATIONS.map(operation => [operation, async (req, res) => {
    if (operation === "initialize") parsedBody = JSON.parse(req.body);
    if (operation === "webhook") {
      const chunks = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      webhookBytes = Buffer.concat(chunks);
    }
    return res.status(200).json({ operation });
  }]));
  const router = createPaystackRouter({ handlers, env:TEST_PAYMENT_ENV });
  const initialize = Readable.from([Buffer.from('{"orderId":"00000000-0000-4000-8000-000000000101"}')]);
  initialize.method = "POST";
  initialize.query = { operation: "initialize" };
  initialize.headers = { "content-type": "application/json" };
  await router(initialize, response());
  assert.deepEqual(parsedBody, { orderId: "00000000-0000-4000-8000-000000000101" });

  const rawWebhook = Buffer.from('{ "event": "preauthorization.reserve.success", "data": {"id": 1}}');
  const webhook = Readable.from([rawWebhook]);
  webhook.method = "POST";
  webhook.query = { operation: "webhook" };
  webhook.headers = { "content-type": "application/json" };
  await router(webhook, response());
  assert.deepEqual(webhookBytes, rawWebhook);
});

test("public storefront config fails closed outside the isolated payment Preview branch", async () => {
  const router = createPaystackRouter({ env: {
    VERCEL_ENV: "preview",
    VERCEL_GIT_COMMIT_REF: "feat/paystack-card-payments",
    STORENEST_PAYMENT_SUPABASE_URL: "https://dkslrhxristaoenngegx.supabase.co",
    STORENEST_PAYMENT_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_isolated_test_key_123456",
  } });
  const ok = response();
  await router({ method: "GET", query: { operation: "storefront-config" }, headers: {} }, ok);
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.body, {
    url: "https://dkslrhxristaoenngegx.supabase.co",
    publishableKey: "sb_publishable_isolated_test_key_123456",
    environment: "payment-preview",
    paystackEnabled: false,
  });
  assert.equal(ok.headers["Cache-Control"], "no-store, max-age=0");

  const blockedRouter = createPaystackRouter({ env: {
    VERCEL_ENV: "preview",
    VERCEL_GIT_COMMIT_REF: "feat/paystack-card-payments",
    STORENEST_PAYMENT_SUPABASE_URL: "https://cypbjzbagezdelmemuhb.supabase.co",
    STORENEST_PAYMENT_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_wrong_project_123456",
  } });
  const blocked = response();
  await blockedRouter({ method: "GET", query: { operation: "storefront-config" }, headers: {} }, blocked);
  assert.equal(blocked.statusCode, 503);
  assert.equal(blocked.body.error, "storefront_config_unavailable");
});
