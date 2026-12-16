"use strict";

// An additional defensive gate for the first controlled live-money test.
// This is not connected to payment handlers and does not activate Live Mode.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ALLOWED_AMOUNTS = Object.freeze([1000, 2000]); // cents: R10 and R20

function assertLivePilotOrder({ env = process.env, order, actor } = {}) {
  if (env.PAYSTACK_LIVE_PILOT_ENABLED !== "true" || env.VERCEL_ENV !== "production"
      || env.PAYSTACK_PAYMENT_MODE !== "live") {
    throw new Error("Live pilot is disabled");
  }
  if (!UUID.test(env.PAYSTACK_LIVE_PILOT_BUSINESS_ID || "")) {
    throw new Error("Live pilot business must be explicitly configured");
  }
  if (!order || typeof order !== "object" || !actor || typeof actor !== "object") {
    throw new Error("Verified order and actor required");
  }
  if (!UUID.test(order.id || "") || !UUID.test(order.business_id || "")
      || !UUID.test(order.customer_user_id || "") || !UUID.test(actor.userId || "")) {
    throw new Error("Verified order and customer identifiers required");
  }
  if (order.business_id !== env.PAYSTACK_LIVE_PILOT_BUSINESS_ID) {
    throw new Error("Business is not enabled for live pilot");
  }
  if (actor.userId !== order.customer_user_id || actor.role !== "customer") {
    throw new Error("Only the authenticated order customer can initialize the pilot");
  }
  if (order.payment_method !== "card" || order.payment_status === "paid"
      || !["new", "pending"].includes(order.status)) {
    throw new Error("Order is ineligible for live pilot authorization");
  }
  if (!Number.isSafeInteger(order.subtotal_cents)
      || !ALLOWED_AMOUNTS.includes(order.subtotal_cents)) {
    throw new Error("Live pilot amount must be R10 or R20");
  }
  // No payment request, capture, repository access or activation is performed here.
  return Object.freeze({ businessId: order.business_id, amountCents: order.subtotal_cents });
}

module.exports = { ALLOWED_AMOUNTS, assertLivePilotOrder };
