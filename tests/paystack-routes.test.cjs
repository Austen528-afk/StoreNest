"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const test = require("node:test");
const { createPaystackRouter, METHODS } = require("../server/paystack/router.cjs");

const ROOT = path.join(__dirname, "..");
const EXPECTED_OPERATIONS = ["initialize", "callback", "webhook", "capture", "release", "status", "reconcile"];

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
  assert.deepEqual(routes.map(route => route.source.split("/").at(-1)), EXPECTED_OPERATIONS);
  assert.deepEqual(routes.map(route => new URL(route.destination, "https://storenest.test").searchParams.get("operation")), EXPECTED_OPERATIONS);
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
  const router = createPaystackRouter({ handlers });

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
  const router = createPaystackRouter({ handlers: Object.fromEntries(EXPECTED_OPERATIONS.map(name => [name, async () => assert.fail("unexpected dispatch")])) });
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
  const router = createPaystackRouter({ handlers });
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
