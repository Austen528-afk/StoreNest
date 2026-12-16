"use strict";

// Internal DINOS-only capture composition. No production route uses this.
const { assertLiveConfiguration } = require("./live-configuration.cjs");
const { requireUuid } = require("./repository.cjs");
const { createPaymentHandlers } = require("./handlers.cjs");
const { createDinosLiveCaptureProvider } = require("./live-capture-provider.cjs");
const { createLiveCaptureRepository } = require("./live-repository.cjs");

function createDinosLiveCapture({env=process.env,repository,provider,now,fetchImpl=globalThis.fetch}={}) {
  assertLiveConfiguration(env);
  if (env.STORENEST_LIVE_PILOT_ENABLED !== "true") {
    throw new Error("DINOS capture disabled");
  }
  const captureRepository=repository===undefined
    ? createLiveCaptureRepository({env,fetchImpl}) : repository;
  if (!captureRepository || typeof captureRepository.getBusinessOrder !== "function" ||
      typeof captureRepository.getCardAttemptByOrderId !== "function" ||
      typeof captureRepository.claimCaptureForCompletedCollection !== "function" ||
      typeof captureRepository.recordCaptureProviderResponse !== "function" ||
      typeof captureRepository.recordCaptureTransportUncertainty !== "function") {
    throw new Error("DINOS capture dependencies unavailable");
  }
  const captureProvider=provider===undefined
    ? createDinosLiveCaptureProvider({env,fetchImpl}) : provider;
  if (!captureProvider || typeof captureProvider.capturePreauthorization !== "function") {
    throw new Error("DINOS capture provider unavailable");
  }
  const businessId=requireUuid(env.STORENEST_LIVE_PILOT_BUSINESS_ID,"pilot business id");
  const ownerId=requireUuid(env.STORENEST_LIVE_PILOT_OWNER_USER_ID,"pilot owner id");
  const subaccount=env.STORENEST_LIVE_PILOT_SUBACCOUNT_CODE;
  if (!/^ACCT_[A-Za-z0-9]+$/.test(subaccount || "")) throw new Error("DINOS subaccount missing");
  const handlers=createPaymentHandlers({
    repository:captureRepository,provider:captureProvider,now,
    capturePreflight:async ({order,businessOwnerUserId})=>{
      if (businessOwnerUserId!==ownerId || order.businessOwnerUserId!==ownerId ||
          order.business_id!==businessId || order.businessSlug!=="dinos" ||
          order.status!=="completed" || order.payment_method!=="card") {
        throw new Error("Order outside the DINOS capture pilot");
      }
      const attempt=await captureRepository.getCardAttemptByOrderId(order.id);
      if (!attempt || attempt.orderId!==order.id || attempt.paymentState!=="funds_reserved" ||
          attempt.subaccountCode!==subaccount || attempt.captureAttemptId ||
          ![1000,2000].includes(attempt.amountCents) ||
          Number(order.subtotal)*100!==attempt.amountCents) {
        throw new Error("DINOS reservation is not eligible for capture");
      }
      // The atomic claim independently enforces consumed PIN, expiry and
      // single-capture constraints. A status check alone never authorizes capture.
    }
  });
  return Object.freeze({capture:handlers.capture});
}
module.exports={createDinosLiveCapture};
