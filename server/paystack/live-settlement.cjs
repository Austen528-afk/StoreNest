"use strict";

// Internal DINOS pilot settlement verification. No public route imports this.
const { assertLiveConfiguration } = require("./live-configuration.cjs");
const { reconcileCapturedSettlement } = require("./reconciliation.cjs");
const { requireUuid } = require("./repository.cjs");

async function verifyDinosLiveSettlement({
  env=process.env, orderId, repository, provider, now=Date.now()
}={}) {
  assertLiveConfiguration(env);
  if (env.STORENEST_LIVE_PILOT_ENABLED!=="true" ||
      !repository || typeof repository.getCardAttemptByOrderId!=="function" ||
      typeof repository.getBusinessOrder!=="function" ||
      typeof repository.recordSettlementConfirmation!=="function") {
    throw new Error("DINOS settlement verification unavailable");
  }
  const id=requireUuid(orderId,"order id");
  const ownerId=requireUuid(env.STORENEST_LIVE_PILOT_OWNER_USER_ID,"pilot owner id");
  const businessId=requireUuid(env.STORENEST_LIVE_PILOT_BUSINESS_ID,"pilot business id");
  const order=await repository.getBusinessOrder(id,ownerId);
  if (!order || order.id!==id || order.business_id!==businessId ||
      order.businessSlug!=="dinos" || order.businessOwnerUserId!==ownerId ||
      order.status!=="completed" || order.payment_method!=="card") {
    throw new Error("Order outside the DINOS settlement pilot");
  }
  const attempt=await repository.getCardAttemptByOrderId(id);
  if (!attempt || attempt.orderId!==id ||
      attempt.subaccountCode!==env.STORENEST_LIVE_PILOT_SUBACCOUNT_CODE ||
      ![1000,2000].includes(attempt.amountCents) ||
      attempt.orderSubtotalCents!==attempt.amountCents ||
      attempt.customerPriceAdjustmentCents!==0 ||
      attempt.recoveredFeeCents!==0 ||
      attempt.currentCommissionCents!==attempt.amountCents/20 ||
      attempt.platformShareCents!==attempt.amountCents/20 ||
      attempt.businessShareCents!==attempt.amountCents*19/20 ||
      Math.round(Number(order.subtotal)*100)!==attempt.amountCents) {
    throw new Error("DINOS pilot gross allocation or price adjustment mismatch");
  }
  // Processor fees are separate evidence, never counted as StoreNest's
  // 5% gross commission. No unapproved customer surcharge is introduced.
  return reconcileCapturedSettlement({attempt,repository,provider,now});
}

module.exports={verifyDinosLiveSettlement};
