"use strict";

// Internal DINOS reservation handling; not attached to a public route.
const { assertLiveConfiguration } = require("./live-configuration.cjs");
const { verifyLivePaystackWebhook } = require("./live-webhook.cjs");
const { verifyDinosReservation } = require("./live-reservation.cjs");
const { requireUuid } = require("./repository.cjs");
const exchange = require("../../payments/paystack-exchange-release.cjs");

async function recordDinosReservation({
  env = process.env, repository, rawBody, signature, legacySignature, nowSeconds
} = {}) {
  assertLiveConfiguration(env);
  if (env.STORENEST_LIVE_PILOT_ENABLED !== "true" ||
      typeof repository?.getCardAttemptByReference !== "function" ||
      typeof repository?.getCustomerOrder !== "function" ||
      typeof repository?.recordCardFundsReserved !== "function") {
    throw new Error("DINOS reservation handler unavailable");
  }
  // Verify first, before any database lookup.
  if (!verifyLivePaystackWebhook({ env, rawBody, signature, legacySignature, nowSeconds })) {
    throw new Error("Invalid Paystack signature");
  }
  const event = exchange.parseVerifiedWebhook(rawBody);
  if (event.event !== "preauthorization.reserve.success") throw new Error("Unexpected event");
  const attempt = await repository.getCardAttemptByReference(event.data.reference);
  if (!attempt) return Object.freeze({ received: true, processed: false, reason: "unknown_reference" });
  const customerId = requireUuid(env.STORENEST_LIVE_PILOT_CUSTOMER_USER_ID, "pilot customer id");
  const order = await repository.getCustomerOrder(attempt.orderId, customerId);
  if (!order || order.id !== attempt.orderId ||
      order.business_id !== env.STORENEST_LIVE_PILOT_BUSINESS_ID ||
      order.businessSlug !== "dinos" || order.customer_user_id !== customerId ||
      order.payment_method !== "card" ||
      Math.round(Number(order.subtotal) * 100) !== attempt.amountCents) {
    throw new Error("Reservation does not match a DINOS pilot order");
  }
  const checked = verifyDinosReservation({
    env, rawBody, signature, legacySignature, attempt, nowSeconds
  });
  if (!checked.accepted) return Object.freeze({ received: true, processed: false, duplicateOrStale: true });
  // The existing PostgreSQL RPC owns atomicity and idempotency; do not
  // implement a separate read-then-write reservation in JavaScript.
  await repository.recordCardFundsReserved({
    reference: checked.reference, eventId: checked.eventId,
    amountCents: checked.amountCents, currency: checked.currency,
    expiresAt: checked.expiresAt, evidenceSha256: checked.evidenceSha256
  });
  return Object.freeze({ received: true, processed: true, paymentState: "funds_reserved" });
}

module.exports = { recordDinosReservation };
