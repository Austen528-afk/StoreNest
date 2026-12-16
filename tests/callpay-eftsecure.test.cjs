"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createExpectation, createReceiver } = require("../server/callpay/eftsecure.cjs");

const input = { businessId: "a", kind: "order", payableId: "123", amountCents: 2000, accountKey: "primary" };
function fixture() {
  const order = createExpectation(input);
  const booking = createExpectation({ ...input, businessId: "b", kind: "booking", accountKey: "replacement" });
  const records = [];
  const receive = createReceiver({
    verifyAndLookup: async token => token === "fake" ? null : token,
    findExpectation: async ref => [order, booking].find(item => item.reference === ref),
    // Synchronous fixture only. Production requires database uniqueness.
    claimOnce(record) {
      const prior = records.find(row => row.reference === record.reference ||
        row.transactionId === record.transactionId);
      if (!prior) {
        records.push(record);
        return "recorded";
      }
      return prior.reference === record.reference && prior.transactionId === record.transactionId
        ? "duplicate" : "conflict";
    }
  });
  const success = { ...order, transactionId: "tx1", status: "success" };
  return { success, booking, records, receive };
}

test("R20 order uses server attribution and never implies bank credit or payout", async () => {
  const { receive, success, records } = fixture();
  assert.equal(await receive({ ...success, businessId: "b", payableId: "forged" }), "recorded");
  assert.deepEqual(records[0], { ...input, reference: success.reference, provider: "callpay",
    method: "eftsecure", currency: "ZAR", transactionId: "tx1", payment: "provider_confirmed",
    settlement: "unverified", distribution: "not_started" });
});

test("changing the account preserves earlier expectations and isolates bookings", async () => {
  const { receive, success, booking, records } = fixture();
  assert.equal(await receive({ ...success, accountKey: booking.accountKey }), "rejected");
  assert.equal(await receive({ ...success, ...booking, transactionId: "tx2" }), "recorded");
  assert.equal(await receive(success), "recorded");
  assert.deepEqual(records.map(r => r.businessId), ["b", "a"]);
});

test("replayed and conflicting transactions cannot record twice in the fixture", async () => {
  const { receive, success, booking, records } = fixture();
  assert.deepEqual(await Promise.all([receive(success), receive(success)]), ["recorded", "duplicate"]);
  assert.equal(await receive({ ...success, ...booking }), "conflict");
  assert.equal(await receive({ ...success, transactionId: "tx2" }), "conflict");
  assert.equal(records.length, 1);
});

test("requires verification and propagates outages without claiming", async () => {
  assert.throws(() => createReceiver({}), TypeError);
  const { receive, records } = fixture();
  assert.equal(await receive("fake"), "rejected");
  const offline = createReceiver({ verifyAndLookup() { throw Error("offline"); },
    findExpectation: assert.fail, claimOnce: assert.fail });
  await assert.rejects(offline(null), /offline/);
  assert.equal(records.length, 0);
});

test("only positive safe integer cents are accepted", () => {
  for (const amountCents of [0, -1, 1.5, "2000", Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => createExpectation({ ...input, amountCents }), TypeError);
  }
});

for (const change of [{ status: "pending" }, { status: "authorized" }, { status: "failed" },
  { status: "expired" }, { provider: "other" }, { method: "card" }, { currency: "USD" },
  { amountCents: 1999 }, { amountCents: "2000" }, { reference: "unknown" }, { transactionId: "" }]) {
  test("rejects " + JSON.stringify(change), async () => {
    const { receive, records, success } = fixture();
    assert.equal(await receive({ ...success, ...change }), "rejected");
    assert.equal(records.length, 0);
  });
}
