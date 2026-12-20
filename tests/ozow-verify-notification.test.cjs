"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { verifyOzowNotification: verify } = require("../server/ozow/verify-notification.cjs");

const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
const secret = "whsec_" + key.toString("base64");
const now = 1797739200;
const event = {
  type: "transaction.complete", timestamp: "2026-12-20T04:00:00Z",
  data: { id: "11111111-2222-4333-8444-555555555555", status: "Successful" }
};

test.beforeEach(t => t.mock.method(Date, "now", () => now * 1000));

function delivery(body = JSON.stringify(event), time = now) {
  const rawBody = Buffer.from(body);
  const sig = createHmac("sha256", key).update("msg_test." + time + ".").update(rawBody).digest("base64");
  return { rawBody, secret, headers: {
    "svix-id": "msg_test", "svix-timestamp": String(time), "svix-signature": "v1," + sig
  }};
}

function reject(input) {
  assert.throws(() => verify(input), { message: "Invalid Ozow notification" });
}

test("independently signed fixture yields only provider evidence on first delivery and retry", () => {
  const input = delivery();
  // Fixed test vector generated independently with Python hmac.digest.
  input.headers["svix-signature"] = "v1,RaDQNTq7LyLXlEvBve5jq7bBO6kIPaB7o1CJO/KbEfc=";
  const result = verify(input);
  assert.deepEqual(result, {
    deliveryId: "msg_test", transactionId: event.data.id,
    providerStatus: "Successful", occurredAt: event.timestamp
  });
  assert.ok(Object.isFrozen(result));
  assert.deepEqual(verify(input), result);
});

test("preserves each non-success status without trusting extra fields", () => {
  for (const status of ["Pending", "Error", "Incomplete"]) {
    const input = delivery(JSON.stringify({ ...event, data: { ...event.data, status, paid: true } }));
    const result = verify(input);
    assert.equal(result.providerStatus, status);
    assert.equal(result.paid, undefined);
  }
});

test("accepts a rotated v1 signature but never another version alone", () => {
  const input = delivery();
  const sig = input.headers["svix-signature"];
  input.headers["svix-signature"] = "v1,invalid " + sig;
  verify(input);
  input.headers["svix-signature"] = sig.replace("v1,", "v2,");
  reject(input);
});

test("rejects changed bytes, identifiers, timestamps and missing headers", () => {
  const input = delivery();
  reject({ ...input, rawBody: Buffer.from(JSON.stringify(event, null, 2)) });
  reject({ ...input, rawBody: event });
  for (const header of Object.keys(input.headers)) {
    for (const value of [undefined, [], "invalid"]) {
      reject({ ...input, headers: { ...input.headers, [header]: value } });
    }
  }
  reject({ ...input, headers: { ...input.headers, "svix-timestamp": String(now - 1) } });
});

test("enforces five-minute delivery tolerance in both directions", () => {
  for (const sign of [1, -1]) {
    verify(delivery(undefined, now + sign * 300));
    reject(delivery(undefined, now + sign * 301));
  }
});

test("rejects wrong, missing or malformed webhook secrets", () => {
  for (const value of [undefined, "whsec_", secret + "!", "whsec_" + Buffer.alloc(32).toString("base64")]) {
    reject({ ...delivery(), secret: value });
  }
});

test("rejects signed invalid payloads and unrelated events", () => {
  for (const patch of [{ type: "refund.complete" }, { timestamp: null }, { data: null },
    { data: { ...event.data, status: "Complete" } }, { data: { ...event.data, id: "wrong" } }]) {
    reject(delivery(JSON.stringify({ ...event, ...patch })));
  }
  reject(delivery("bad JSON"));
  reject(delivery(" ".repeat(65537)));
});
