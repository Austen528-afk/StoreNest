"use strict";

// Validate a DINOS live reservation against a trusted server-side payment attempt.
// No database writes, Paystack requests, or public routes.
const { assertLiveConfiguration } = require("./live-configuration.cjs");
const { verifyLivePaystackWebhook } = require("./live-webhook.cjs");
const exchange = require("../../payments/paystack-exchange-release.cjs");

function verifyDinosReservation({ env = process.env, rawBody, signature, legacySignature, attempt, nowSeconds } = {}) {
  assertLiveConfiguration(env);
  if (env.STORENEST_LIVE_PILOT_ENABLED !== "true") throw new Error("DINOS pilot disabled");
  const subaccount = env.STORENEST_LIVE_PILOT_SUBACCOUNT_CODE;
  if (typeof subaccount !== "string" || !/^ACCT_[A-Za-z0-9]+$/.test(subaccount)) {
    throw new Error("DINOS subaccount unavailable");
  }
  if (!verifyLivePaystackWebhook({ env, rawBody, signature, legacySignature, nowSeconds })) {
    throw new Error("Invalid Paystack signature");
  }
  const event = exchange.parseVerifiedWebhook(rawBody);
  if (event.event !== "preauthorization.reserve.success") throw new Error("Unexpected reservation event");
  if (!attempt || typeof attempt !== "object" ||
      attempt.subaccountCode !== subaccount ||
      ![1000, 2000].includes(attempt.amountCents) ||
      typeof attempt.reference !== "string" ||
      typeof attempt.orderId !== "string") throw new Error("Reservation outside DINOS pilot");
  if (attempt.paymentState !== "awaiting_authorization") {
    return Object.freeze({ accepted: false, duplicateOrStale: true });
  }
  const validated = exchange.validatePreauthorizationEvent(event, {
    reference: attempt.reference,
    reservedAmountCents: attempt.amountCents,
    currency: "ZAR"
  });
  const expiry = event.data.expiry_date ?? event.data.expires_at;
  if (typeof expiry !== "string" || !Number.isFinite(Date.parse(expiry))) {
    throw new Error("Reservation expiry missing");
  }
  const eventId = event.data.id ?? event.data.transaction_id;
  if ((typeof eventId !== "string" && typeof eventId !== "number") ||
      String(eventId).length > 200 || !String(eventId)) throw new Error("Reservation event ID missing");
  return Object.freeze({
    accepted: true, reference: validated.reference,
    amountCents: validated.providerAmountCents,
    currency: "ZAR", expiresAt: expiry,
    eventId: "reserve:" + String(eventId),
    evidenceSha256: require("node:crypto").createHash("sha256").update(rawBody).digest("hex")
  });
}

module.exports = { verifyDinosReservation };
