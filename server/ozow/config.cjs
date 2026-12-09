"use strict";

// Server-only Ozow merchant configuration. Never expose these values to browsers.
// The merchant's settlement bank account is verified/configured with Ozow,
// independently of StoreNest HQ's EFT banking configuration.
const { createOzowClient } = require("./one-api-client.cjs");

function readOzowConfiguration(env = process.env) {
  const enabled = env.OZOW_ENABLED === "true";
  const environment = env.OZOW_ENVIRONMENT || "production";
  if (environment !== "staging" && environment !== "production") {
    throw new Error("Invalid OZOW_ENVIRONMENT");
  }
  if (!enabled) return Object.freeze({ enabled: false, environment });
  const clientId = env.OZOW_CLIENT_ID?.trim();
  const clientSecret = env.OZOW_CLIENT_SECRET?.trim();
  const siteCode = env.OZOW_SITE_CODE?.trim();
  if (!clientId || !clientSecret || !siteCode) {
    throw new Error("Ozow is enabled but merchant credentials are incomplete");
  }
  // Live payments require a second, explicit server-only opt-in.
  if (environment === "production" && env.OZOW_LIVE_PAYMENTS_ENABLED !== "true") {
    throw new Error("Ozow live payments have not been explicitly enabled");
  }
  return Object.freeze({ enabled: true, environment, clientId, clientSecret, siteCode });
}

function createConfiguredOzowClient({ env = process.env, fetchImpl } = {}) {
  const config = readOzowConfiguration(env);
  if (!config.enabled) return null;
  return createOzowClient({
    environment: config.environment,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    siteCode: config.siteCode,
    fetchImpl
  });
}

module.exports = { readOzowConfiguration, createConfiguredOzowClient };
