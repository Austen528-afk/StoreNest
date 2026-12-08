"use strict";

// Pilot-only initialization composition. Not connected to the router or public
// serverless endpoints. This module cannot authorize capture or settlement.
const { assertLiveConfiguration } = require("./live-configuration.cjs");
const { assertDinosLivePilot } = require("./live-pilot-guard.cjs");
const { createPaymentHandlers } = require("./handlers.cjs");

function createLivePilotInitialization({
  env = process.env, repository, provider, pricingResolver, callbackUrl
} = {}) {
  assertLiveConfiguration(env);
  if (env.STORENEST_LIVE_PILOT_ENABLED !== "true") {
    throw new Error("DINOS live pilot is disabled");
  }
  if (!repository || !provider || typeof provider.initializePreauthorization !== "function" ||
      typeof pricingResolver !== "function" || typeof callbackUrl !== "string") {
    throw new Error("Live payment dependencies are not configured");
  }
  // Keep a single trusted server-side preflight between the authenticated
  // Primary order lookup and any attempt creation or provider call.
  const handlers = createPaymentHandlers({
    repository,
    provider,
    pricingResolver,
    callbackUrl,
    initializePreflight: ({ order, customerUserId }) =>
      assertDinosLivePilot({ env, order, customerUserId }),
  });
  // Deliberately expose initialization only; not capture, release, or webhook.
  // Production routing remains disabled by mode.cjs and router.cjs.
  return Object.freeze({ initialize: handlers.initialize });
}

module.exports = { createLivePilotInitialization };
