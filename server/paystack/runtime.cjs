"use strict";

const { createPaystackTestClient } = require("./client.cjs");
const { createPaymentRepository, assertIsolatedSupabaseEnvironment } = require("./repository.cjs");
const { createPaymentHandlers } = require("./handlers.cjs");
const { getPaymentAccess } = require("./mode.cjs");

function createPaymentRuntime({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  if (!getPaymentAccess(env).allowed) throw new Error("Paystack payment mode is disabled");
  assertIsolatedSupabaseEnvironment(env);
  const repository = createPaymentRepository({ env, fetchImpl });
  let provider = null;
  let providerSetupError = null;
  try {
    provider = createPaystackTestClient({ env, fetchImpl });
  } catch (error) {
    providerSetupError = error;
  }
  return Object.freeze({
    repository,
    provider,
    providerSetupError,
    handlers: createPaymentHandlers({
      repository,
      provider,
      // The attempt RPC rechecks the reference against the locked DEMO S policy row.
      pricingResolver: () => ({
        status: env.PAYSTACK_PRICING_POLICY_STATUS,
        approvalReference: env.PAYSTACK_PRICING_POLICY_REFERENCE === env.PAYSTACK_PREAUTHORIZATION_APPROVAL_REFERENCE
          ? null : env.PAYSTACK_PRICING_POLICY_REFERENCE,
        providerFeeBearer: env.PAYSTACK_PREAUTH_FEE_BEARER,
        customerPriceAdjustmentCents: 0,
      }),
      webhookSecret: env.PAYSTACK_TEST_WEBHOOK_SECRET,
      apiSecret: typeof env.PAYSTACK_SECRET_KEY === "string" && env.PAYSTACK_SECRET_KEY.startsWith("sk_test_")
        ? env.PAYSTACK_SECRET_KEY : undefined,
      callbackUrl: () => previewCallbackUrl(env),
      storefrontReturnUrl: slug => previewStorefrontReturnUrl(env, slug),
      resolutionOperationsEnabled: env.PAYSTACK_RESOLUTION_OPERATIONS_ENABLED === "true",
      reconciliationOperationsEnabled: env.PAYSTACK_RECONCILIATION_ENABLED === "true",
      reconciliationToken: env.PAYSTACK_RECONCILIATION_TOKEN,
    }),
  });
}

function previewCallbackUrl(env) {
  if (env.VERCEL_ENV !== "preview" || !["feat/paystack-card-payments", "feat/paystack-main-integration"].includes(env.VERCEL_GIT_COMMIT_REF)) return undefined;
  return "https://dkslrhxristaoenngegx.supabase.co/functions/v1/paystack-test/callback";
}

function previewStorefrontReturnUrl(env, businessSlug) {
  const hostname = env.VERCEL_BRANCH_URL || env.VERCEL_URL;
  if (typeof hostname !== "string" || !/^[a-z0-9.-]+\.vercel\.app$/i.test(hostname)) return undefined;
  if (typeof businessSlug !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(businessSlug)) return undefined;
  const url = new URL(`https://${hostname}/storefront.html`);
  url.searchParams.set("slug", businessSlug);
  url.searchParams.set("paystackReturn", "1");
  return url.toString();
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

module.exports = { createPaymentRuntime, previewCallbackUrl, previewStorefrontReturnUrl, serverlessHandler };
