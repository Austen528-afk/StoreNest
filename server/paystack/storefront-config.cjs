"use strict";

const PRODUCTION_PROJECT_REF = "cypbjzbagezdelmemuhb";
const PAYMENT_PREVIEW_PROJECT_REF = "dkslrhxristaoenngegx";
const PAYMENT_BRANCH = "feat/paystack-card-payments";
const { getPaymentAccess } = require("./mode.cjs");

// This is a publishable key already used by the public production storefront.
// It is returned only to production deployments. Payment Previews require the
// separately branch-scoped isolated project variables below.
const PRODUCTION_CONFIG = Object.freeze({
  url: `https://${PRODUCTION_PROJECT_REF}.supabase.co`,
  publishableKey: "sb_publishable_8W8zyYtggQMWoFlnxrzoVA_BUKjQ9va",
  environment: "production",
  paystackEnabled: false,
});

function resolveStorefrontConfig(env = process.env) {
  if (env.VERCEL_ENV === "production") return PRODUCTION_CONFIG;

  if (env.VERCEL_ENV !== "preview" || ![PAYMENT_BRANCH, "feat/paystack-main-integration", "feat/eft-realtime-detection"].includes(env.VERCEL_GIT_COMMIT_REF)) {
    throw new Error("Storefront database access is disabled on this deployment.");
  }

  const url = validateSupabaseUrl(env.STORENEST_PAYMENT_SUPABASE_URL, PAYMENT_PREVIEW_PROJECT_REF);
  const publishableKey = validatePublishableKey(env.STORENEST_PAYMENT_SUPABASE_PUBLISHABLE_KEY);
  return Object.freeze({ url, publishableKey, environment: "payment-preview",
    paystackEnabled: env.VERCEL_GIT_COMMIT_REF !== "feat/eft-realtime-detection" && getPaymentAccess(env).allowed });
}

function validateSupabaseUrl(value, expectedProjectRef) {
  let url;
  try { url = new URL(value); } catch { throw new Error("Storefront database URL is invalid."); }
  if (url.protocol !== "https:" || url.hostname !== `${expectedProjectRef}.supabase.co`
      || url.pathname !== "/" || url.search || url.hash || url.port) {
    throw new Error("Storefront database project does not match the allowed deployment.");
  }
  return url.origin;
}

function validatePublishableKey(value) {
  if (typeof value !== "string" || value.length < 20 || value.length > 4096
      || value.startsWith("sb_secret_") || !/^(?:sb_publishable_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9._-]+)$/.test(value)) {
    throw new Error("Storefront publishable key is invalid.");
  }
  return value;
}

function storefrontConfigHandler({ env = process.env } = {}) {
  return function handleStorefrontConfig(req, res) {
    setHeaders(res);
    if (req?.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).json({ error: "method_not_allowed" });
    }
    try {
      return res.status(200).json(resolveStorefrontConfig(env));
    } catch {
      return res.status(503).json({ error: "storefront_config_unavailable" });
    }
  };
}

function setHeaders(res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
}

module.exports = {
  PAYMENT_BRANCH,
  PAYMENT_PREVIEW_PROJECT_REF,
  PRODUCTION_PROJECT_REF,
  resolveStorefrontConfig,
  storefrontConfigHandler,
  validatePublishableKey,
  validateSupabaseUrl,
};
