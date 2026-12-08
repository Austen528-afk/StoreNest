"use strict";

// Pilot-only initialization composition. Not connected to the router or public
// serverless endpoints. This module cannot authorize capture or settlement.
const { assertLiveConfiguration } = require("./live-configuration.cjs");
const { assertDinosLivePilot } = require("./live-pilot-guard.cjs");
const { createPaymentHandlers } = require("./handlers.cjs");
const { createLivePilotProvider } = require("./live-provider.cjs");
const { createLivePaymentRepository } = require("./live-repository.cjs");

function createLivePilotInitialization({
  env = process.env, repository, provider, pricingResolver, callbackUrl,
  fetchImpl = globalThis.fetch
} = {}) {
  assertLiveConfiguration(env);
  if (env.STORENEST_LIVE_PILOT_ENABLED !== "true") {
    throw new Error("DINOS live pilot is disabled");
  }
  if (typeof pricingResolver !== "function" || typeof callbackUrl !== "string") {
    throw new Error("Live payment dependencies are not configured");
  }
  const liveRepository = repository === undefined
    ? createLivePaymentRepository({ env, fetchImpl }) : repository;
  if (!liveRepository || typeof liveRepository.authenticateUser !== "function" ||
      typeof liveRepository.getCustomerOrder !== "function") {
    throw new Error("Live payment repository unavailable");
  }
  // Reuse the dedicated live provider when one was not injected for testing.
  // No provider request occurs during composition; there is no public route.
  const liveProvider = provider === undefined
    ? createLivePilotProvider({ env, fetchImpl }) : provider;
  if (!liveProvider || typeof liveProvider.initializePreauthorization !== "function") {
    throw new Error("Live Paystack provider unavailable");
  }
  // Keep a single trusted server-side preflight between the authenticated
  // Primary order lookup and any attempt creation or provider call.
  const handlers = createPaymentHandlers({
    repository: liveRepository,
    provider: liveProvider,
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
