const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { verifyPaystackWebhookSignature } = require("../payments/paystack-exchange-release.cjs");
const gateway = import("../supabase/functions/paystack-test/gateway.mjs");
const base = "https://gateway.example/paystack-test";
const origin = "https://storenest-git-feat-paystack-card-bba2ad-emmanuelmatome528-3754.vercel.app";
const fixture = "synthetic-credential";

test("gateway routes are closed by default", async () => {
  const { forwardPaymentRequest } = await gateway;
  for (const [path, method, status] of [["/other","GET",404],["/webhook","GET",405],["/callback","POST",405],["/callback?url=elsewhere","GET",400],["/callback","GET",503]]) {
    const response = await forwardPaymentRequest(new Request(base + path, { method }), null, assert.fail);
    assert.equal(response.status, status);
  }
});

test("only fixed callback receives the credential and no upstream redirect or cookie escapes", async () => {
  const { forwardPaymentRequest } = await gateway;
  const request = new Request(base + "/callback?reference=fixture-ref", { headers: { cookie: "private=value" } });
  for (const status of [200, 302]) {
    const response = await forwardPaymentRequest(request, fixture, async (url, init) => {
      assert.equal(url.href, origin + "/api/paystack/callback?reference=fixture-ref");
      assert.equal(init.redirect, "manual");
      assert.equal(init.headers.get("cookie"), null);
      assert.equal(init.headers.get("x-vercel-protection-bypass"), fixture);
      return Response.json({ orderId: "synthetic", reference: "fixture-ref", paymentState: "verification_pending", extra: fixture }, { status, headers: {location: "https://example.org", "set-cookie": fixture} });
    });
    assert.equal(response.status, status === 200 ? 200 : 502);
    assert.equal(response.headers.has("location"), false);
    assert.equal(response.headers.has("set-cookie"), false);
    assert.equal((await response.text()).includes(fixture), false);
  }
});

test("webhook forwards original bytes and both signature formats to the existing verifier", async () => {
  const { forwardPaymentRequest } = await gateway;
  const raw = Buffer.from('{ "text": "café" }\r\n');
  const now = 1700000000;
  const digest = prefix => createHmac("sha512", "fixture-signing-key").update(prefix).update(raw).digest("hex");
  for (const [header, signature] of [["x-paystack-signature", digest("")], ["paystack-signature", "t=" + now + ",v1=fixture:" + digest(now + ".")]]) {
    for (const modified of [false, true]) {
      const body = modified ? Buffer.concat([raw, Buffer.from(" ")]) : raw;
      const response = await forwardPaymentRequest(new Request(base + "/webhook", { method: "POST", body, headers: { [header]: signature } }), fixture, async (url, init) => {
        assert.equal(url.href, origin + "/api/paystack/webhook");
        assert.deepEqual(Buffer.from(init.body), body);
        const verification = verifyPaystackWebhookSignature({ rawBody: Buffer.from(init.body), apiSecret: "fixture-signing-key", webhookSecret: "fixture-signing-key", nowSeconds: now, legacySignature: init.headers.get("x-paystack-signature"), paystackSignature: init.headers.get("paystack-signature") });
        return verification.valid ? Response.json({received: true}) : Response.json({error: "invalid_webhook_signature"}, {status: 401});
      });
      assert.equal(response.status, modified ? 401 : 200);
    }
  }
});
