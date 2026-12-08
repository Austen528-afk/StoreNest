"use strict";

// Live-mode configuration validation only. This module makes no network calls,
// has no access to payment handlers and NEVER enables production payments.
// The existing getPaymentAccess() switch remains fail-closed.
const PRODUCTION_PROJECT_REF = "cypbjzbagezdelmemuhb";

function assertLiveConfiguration(env = process.env) {
  if (env.VERCEL_ENV !== "production" || env.VERCEL_GIT_COMMIT_REF !== "main") {
    throw new Error("Live payment configuration requires the production main deployment");
  }
  if (env.PAYSTACK_PAYMENT_MODE !== "live") {
    throw new Error("Live payment configuration is not selected");
  }
  if (env.PAYSTACK_TEST_MODE === "true") {
    throw new Error("Test credentials cannot be combined with Live Mode");
  }
  if (typeof env.PAYSTACK_LIVE_SECRET_KEY !== "string" ||
      !/^sk_live_[A-Za-z0-9_-]{8,}$/.test(env.PAYSTACK_LIVE_SECRET_KEY)) {
    throw new Error("A dedicated live Paystack credential is required");
  }
  if (typeof env.PAYSTACK_LIVE_WEBHOOK_SECRET !== "string" ||
      !/^whsec_[A-Za-z0-9_-]{8,}$/.test(env.PAYSTACK_LIVE_WEBHOOK_SECRET)) {
    throw new Error("A dedicated live webhook verification secret is required");
  }
  if (typeof env.PAYSTACK_LIVE_PREAUTHORIZATION_APPROVAL_REFERENCE !== "string" ||
      !env.PAYSTACK_LIVE_PREAUTHORIZATION_APPROVAL_REFERENCE.trim()) {
    throw new Error("Live preauthorization approval must be confirmed");
  }
  let url;
  try {
    url = new URL(env.STORENEST_LIVE_PAYMENT_SUPABASE_URL);
  } catch {
    throw new Error("Live payment database URL is invalid");
  }
  if (url.protocol !== "https:" ||
      url.origin !== `https://${PRODUCTION_PROJECT_REF}.supabase.co` ||
      url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Live payment database must be Primary Supabase");
  }
  const publicKey = env.STORENEST_LIVE_PAYMENT_SUPABASE_PUBLISHABLE_KEY;
  const serviceKey = env.STORENEST_LIVE_PAYMENT_SUPABASE_SERVICE_ROLE_KEY;
  if (typeof publicKey !== "string" || !/^(?:sb_publishable_[A-Za-z0-9_-]{10,}|eyJ[A-Za-z0-9._-]{20,})$/.test(publicKey) ||
      typeof serviceKey !== "string" || serviceKey.length < 20 ||
      publicKey === serviceKey || serviceKey.startsWith("sb_publishable_")) {
    throw new Error("Dedicated production Supabase credentials are required");
  }
  // Return no secrets and never return an authorization flag: callers must
  // separately implement and approve the real transaction runtime.
  return Object.freeze({ environment: "production", projectRef: PRODUCTION_PROJECT_REF });
}

module.exports = { assertLiveConfiguration };
