"use strict";

// Internal DINOS pilot settlement verification. No public route imports this.
const { assertLiveConfiguration } = require("./live-configuration.cjs");
const { reconcileCapturedSettlement } = require("./reconciliation.cjs");
const { requireUuid } = require("./repository.cjs");
const { createLiveSettlementRepository } = require("./live-repository.cjs");
const { createDinosLiveSettlementProvider } = require("./live-settlement-provider.cjs");

async function verifyDinosLiveSettlement({
  env=process.env, orderId, repository, provider, fetchImpl=globalThis.fetch, now=Date.now()
}={}) {
  assertLiveConfiguration(env);
  if (env.STORENEST_LIVE_PILOT_ENABLED!=="true") throw new Error("DINOS pilot disabled");
  const settlementRepository=repository===undefined
    ? createLiveSettlementRepository({env,fetchImpl}) : repository;
  const settlementProvider=provider===undefined
    ? createDinosLiveSettlementProvider({env,fetchImpl}) : provider;
  if (!settlementRepository || typeof settlementRepository.getCardAttemptByOrderId!=="function" ||
      typeof settlementRepository.getBusinessOrder!=="function" ||
      typeof settlementRepository.recordSettlementConfirmation!=="function") {
    throw new Error("DINOS settlement verification unavailable");
  }
  const id=requireUuid(orderId,"order id");
  const ownerId=requireUuid(env.STORENEST_LIVE_PILOT_OWNER_USER_ID,"pilot owner id");
  const businessId=requireUuid(env.STORENEST_LIVE_PILOT_BUSINESS_ID,"pilot business id");
  const order=await settlementRepository.getBusinessOrder(id,ownerId);
  if (!order || order.id!==id || order.business_id!==businessId ||
      order.businessSlug!=="dinos" || order.businessOwnerUserId!==ownerId ||
      order.status!=="completed" || order.payment_method!=="card") {
    throw new Error("Order outside the DINOS settlement pilot");
  }
  const attempt=await settlementRepository.getCardAttemptByOrderId(id);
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
  return reconcileCapturedSettlement({attempt,repository:settlementRepository,provider:settlementProvider,now});
}

module.exports={verifyDinosLiveSettlement};
