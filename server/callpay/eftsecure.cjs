"use strict";

const { randomUUID } = require("node:crypto");

function validId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

// Internal StoreNest model only. Supply the payable from trusted server data.
// The account key identifies a verified StoreNest destination, never a seller.
function createExpectation({ businessId, kind, payableId, amountCents, accountKey }) {
  if (![businessId, payableId, accountKey].every(validId) ||
      !["order", "booking"].includes(kind) ||
      !Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new TypeError("Invalid Callpay payment expectation");
  }
  return Object.freeze({
    provider: "callpay", method: "eftsecure", reference: randomUUID(),
    businessId, kind, payableId, amountCents, currency: "ZAR", accountKey
  });
}

// verifyAndLookup must authenticate the notification and return an independently
// verified, normalized transaction. No default transport or raw-event fallback.
// claimOnce must atomically enforce unique provider transaction and expectation.
function createReceiver({ verifyAndLookup, findExpectation, claimOnce }) {
  if (![verifyAndLookup, findExpectation, claimOnce].every(fn => typeof fn === "function")) {
    throw new TypeError("Missing Callpay receiver dependency");
  }
  return async function receive(rawNotification) {
    const tx = await verifyAndLookup(rawNotification);
    if (!tx || tx.provider !== "callpay" || tx.method !== "eftsecure" ||
        tx.status !== "success" || !validId(tx.transactionId) || !validId(tx.reference) ||
        tx.currency !== "ZAR" || !Number.isSafeInteger(tx.amountCents) ||
        tx.amountCents <= 0 || !validId(tx.accountKey)) return "rejected";

    const expected = await findExpectation(tx.reference);
    if (!expected || !["provider", "method", "accountKey", "reference", "amountCents", "currency"]
      .every(key => expected[key] === tx[key])) return "rejected";

    // Attribution comes exclusively from the stored expectation.
    const result = await claimOnce(Object.freeze({
      ...expected, transactionId: tx.transactionId,
      payment: "provider_confirmed", settlement: "unverified", distribution: "not_started"
    }));
    if (!["recorded", "duplicate", "conflict"].includes(result)) {
      throw new Error("Unknown Callpay claim outcome");
    }
    return result;
  };
}

module.exports = { createExpectation, createReceiver };
