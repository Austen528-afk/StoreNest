"use strict";

const { createPaystackTestClient } = require("./client.cjs");
const { createPaymentRepository, assertIsolatedSupabaseEnvironment } = require("./repository.cjs");
const { createPaymentHandlers } = require("./handlers.cjs");

function createPaymentRuntime({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  assertIsolatedSupabaseEnvironment(env);
  const repository = createPaymentRepository({ env, fetchImpl });
  let provider = null;
  let providerSetupError = null;
  try {
    provider = createPaystackTestClient({ env, fetchImpl });
  } catch (error) {
    providerSetupError = error;
  }
  const callbackUrl = previewCallbackUrl(env);
  return Object.freeze({
    repository,
    provider,
    providerSetupError,
    handlers: createPaymentHandlers({
      repository,
      provider,
      webhookSecret: env.PAYSTACK_TEST_WEBHOOK_SECRET,
      apiSecret: typeof env.PAYSTACK_SECRET_KEY === "string" && env.PAYSTACK_SECRET_KEY.startsWith("sk_test_")
        ? env.PAYSTACK_SECRET_KEY : undefined,
      callbackUrl,
      resolutionOperationsEnabled: env.PAYSTACK_RESOLUTION_OPERATIONS_ENABLED === "true",
      reconciliationOperationsEnabled: env.PAYSTACK_RECONCILIATION_ENABLED === "true",
      reconciliationToken: env.PAYSTACK_RECONCILIATION_TOKEN,
    }),
  });
}

function previewCallbackUrl(env) {
  const hostname = env.VERCEL_BRANCH_URL || env.VERCEL_URL;
  if (typeof hostname !== "string" || !/^[a-z0-9.-]+\.vercel\.app$/i.test(hostname)) {
    return undefined;
  }
  try {
    const url = new URL(`https://${hostname}/api/paystack/callback`);
    if (url.protocol !== "https:") return undefined;
    return url.toString();
  } catch { return undefined; }
}

function serverlessHandler(name) {
  return async function handler(req, res) {
    try {
      const runtime = createPaymentRuntime();
      return runtime.handlers[name](req, res);
    } catch (error) {
      console.warn("StoreNest payment Preview endpoint is not configured", { endpoint: name });
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      return res.status(503).json({ error: "payment_preview_not_configured" });
    }
  };
}

module.exports = { createPaymentRuntime, previewCallbackUrl, serverlessHandler };
