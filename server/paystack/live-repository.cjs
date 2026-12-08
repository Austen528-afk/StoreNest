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
  // Restrict this pilot adapter to initialization-only methods. The original
  // repository still owns all atomic ledger operations, but capture, release,
  // settlement, and reconciliation must not be reachable from this adapter.
  return Object.freeze({
    authenticateUser: (...args) => base.authenticateUser(...args),
    getCustomerOrder: (...args) => base.getCustomerOrder(...args),
    getCardAttemptByOrderId: (...args) => base.getCardAttemptByOrderId(...args),
    createCardPaymentAttempt: (...args) => base.createCardPaymentAttempt(...args),
  });
}

module.exports = { createLivePaymentRepository };
