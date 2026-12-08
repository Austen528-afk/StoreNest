"use strict";

// Production pilot preflight, intentionally NOT connected to payment routes.
// Only a server-side, authenticated order loaded from Primary may be passed.
// A passing preflight is not permission to move money; the global payment gate
// stays closed until the production runtime, migrations and approvals exist.
const { requireUuid } = require("./repository.cjs");

function assertDinosLivePilot({ env = process.env, order, customerUserId } = {}) {
  if (env.VERCEL_ENV !== "production" || env.VERCEL_GIT_COMMIT_REF !== "main" ||
      env.PAYSTACK_PAYMENT_MODE !== "live" ||
      env.STORENEST_LIVE_PILOT_ENABLED !== "true" ||
      env.PAYSTACK_TEST_MODE === "true") {
    throw new Error("Live pilot is disabled");
  }

  const expectedBusinessId = requireUuid(env.STORENEST_LIVE_PILOT_BUSINESS_ID, "pilot business id");
  const expectedCustomerId = requireUuid(env.STORENEST_LIVE_PILOT_CUSTOMER_USER_ID, "pilot customer id");
  if (typeof env.STORENEST_LIVE_PILOT_APPROVAL_REFERENCE !== "string" ||
      !env.STORENEST_LIVE_PILOT_APPROVAL_REFERENCE.trim()) {
    throw new Error("Live pilot requires explicit operator approval");
  }
  requireUuid(customerUserId, "authenticated customer id");
  if (!order || typeof order !== "object") throw new Error("An authenticated order is required");
  const orderId = requireUuid(order.id, "order id");
  if (order.business_id !== expectedBusinessId || order.businessSlug !== "dinos" ||
      order.customer_user_id !== expectedCustomerId || customerUserId !== expectedCustomerId) {
    throw new Error("Order is outside the DINOS live pilot");
  }
  if (order.payment_method !== "card" || order.status !== "new" ||
      !["unpaid", "pending"].includes(order.payment_status)) {
    throw new Error("Order is not eligible for pilot authorization");
  }
  // PostgreSQL numeric values can be decoded as numbers or strings.
  const amount = String(order.subtotal);
  if (amount !== "10" && amount !== "10.00" &&
      amount !== "20" && amount !== "20.00") {
    throw new Error("Pilot payment amount must be R10 or R20");
  }
  if (order.currency !== undefined && order.currency !== "ZAR") {
    throw new Error("Pilot supports ZAR only");
  }
  return Object.freeze({ orderId, businessId: expectedBusinessId, amountCents: amount.startsWith("10") ? 1000 : 2000 });
}

module.exports = { assertDinosLivePilot };
