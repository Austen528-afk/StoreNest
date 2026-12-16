"use strict";

// Production repository adapter for the DINOS pilot. No public route uses it.
// Reuses the existing payment ledger and authentication code; never points at DEMO S.
const { assertLiveConfiguration } = require("./live-configuration.cjs");
const { createPaymentRepositoryWithConfig } = require("./repository.cjs");

function verifiedBase({ env, fetchImpl }) {
  assertLiveConfiguration(env);
  if (env.STORENEST_LIVE_PILOT_ENABLED !== "true") {
    throw new Error("DINOS live pilot is disabled");
  }
  const base = createPaymentRepositoryWithConfig({
    config: Object.freeze({
      url: "https://cypbjzbagezdelmemuhb.supabase.co",
      publishableKey: env.STORENEST_LIVE_PAYMENT_SUPABASE_PUBLISHABLE_KEY,
      serviceKey: env.STORENEST_LIVE_PAYMENT_SUPABASE_SERVICE_ROLE_KEY,
    }),
    fetchImpl
  });
  return base;
}

function createLivePaymentRepository({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const base = verifiedBase({ env, fetchImpl });
  return Object.freeze({
    authenticateUser: (...args) => base.authenticateUser(...args),
    getCustomerOrder: (...args) => base.getCustomerOrder(...args),
    getCardAttemptByOrderId: (...args) => base.getCardAttemptByOrderId(...args),
    getCardAttemptByReference: (...args) => base.getCardAttemptByReference(...args),
    recordCardFundsReserved: (...args) => base.recordCardFundsReserved(...args),
    createCardPaymentAttempt: (...args) => base.createCardPaymentAttempt(...args),
  });
}

// Separate capability-limited adapter for owner-authorized PIN-gated capture.
// No settlement, release or administrative ledger methods are exposed.
function createLiveCaptureRepository({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const base = verifiedBase({ env, fetchImpl });
  return Object.freeze({
    authenticateUser: (...args) => base.authenticateUser(...args),
    getBusinessOrder: (...args) => base.getBusinessOrder(...args),
    getCardAttemptByOrderId: (...args) => base.getCardAttemptByOrderId(...args),
    claimCaptureForCompletedCollection: (...args) => base.claimCaptureForCompletedCollection(...args),
    recordCaptureProviderResponse: (...args) => base.recordCaptureProviderResponse(...args),
    recordCaptureTransportUncertainty: (...args) => base.recordCaptureTransportUncertainty(...args),
  });
}

// Settlement capability is separate and limited to evidence lookup and recording.
// All order and ledger methods reuse the existing Primary Supabase adapter.
function createLiveSettlementRepository({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const base = verifiedBase({ env, fetchImpl });
  return Object.freeze({
    getBusinessOrder: (...args) => base.getBusinessOrder(...args),
    getCardAttemptByOrderId: (...args) => base.getCardAttemptByOrderId(...args),
    recordSettlementConfirmation: (...args) => base.recordSettlementConfirmation(...args),
  });
}

module.exports = { createLivePaymentRepository, createLiveCaptureRepository, createLiveSettlementRepository };
