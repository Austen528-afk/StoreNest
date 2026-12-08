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
  return createPaymentRepositoryWithConfig({
    config: Object.freeze({
      url: "https://cypbjzbagezdelmemuhb.supabase.co",
      publishableKey: env.STORENEST_LIVE_PAYMENT_SUPABASE_PUBLISHABLE_KEY,
      serviceKey: env.STORENEST_LIVE_PAYMENT_SUPABASE_SERVICE_ROLE_KEY,
    }),
    fetchImpl
  });
}

module.exports = { createLivePaymentRepository };
