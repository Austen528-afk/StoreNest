"use strict";

// Production repository adapter for the DINOS pilot. No public route uses it.
// Reuses the existing payment ledger and authentication code; never points at DEMO S.
const { assertLiveConfiguration } = require("./live-configuration.cjs");
const { createPaymentRepositoryWithConfig } = require("./repository.cjs");

function createLivePaymentRepository({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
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
  // Reuse the existing atomic reservation RPC, but do not expose capture,
  // release, or settlement operations in this pilot adapter.
  return Object.freeze({
    authenticateUser: (...args) => base.authenticateUser(...args),
    getCustomerOrder: (...args) => base.getCustomerOrder(...args),
    getCardAttemptByOrderId: (...args) => base.getCardAttemptByOrderId(...args),
    getCardAttemptByReference: (...args) => base.getCardAttemptByReference(...args),
    recordCardFundsReserved: (...args) => base.recordCardFundsReserved(...args),
    createCardPaymentAttempt: (...args) => base.createCardPaymentAttempt(...args),
  });
}

module.exports = { createLivePaymentRepository };
