"use strict";

// Signature validation only. No payment request or database mutation.
// Prefer Paystack's timestamp-bound signing secret when that header is present;
// accept the older API-key HMAC only when the new header is absent.
const { verifyPaystackWebhookSignature } = require("../../payments/paystack-exchange-release.cjs");

function verifyLivePaystackWebhook({
  rawBody, signature, legacySignature, env = process.env,
  nowSeconds = Math.floor(Date.now() / 1000)
} = {}) {
  if (env.VERCEL_ENV !== "production" || env.VERCEL_GIT_COMMIT_REF !== "main" ||
      env.PAYSTACK_PAYMENT_MODE !== "live" || env.PAYSTACK_TEST_MODE === "true") {
    return false;
  }
  if (!Buffer.isBuffer(rawBody) || !rawBody.length || rawBody.length > 1024 * 1024) return false;
  const liveSecret = env.PAYSTACK_LIVE_SECRET_KEY;
  if (typeof liveSecret !== "string" || !/^sk_live_[A-Za-z0-9_-]{8,}$/.test(liveSecret)) return false;

  if (signature !== undefined && signature !== null) {
    const signingSecret = env.PAYSTACK_LIVE_WEBHOOK_SECRET;
    if (typeof signature !== "string" || typeof signingSecret !== "string" ||
        !/^whsec_[A-Za-z0-9_-]{8,}$/.test(signingSecret)) return false;
    return verifyPaystackWebhookSignature({
      rawBody, paystackSignature: signature, webhookSecret: signingSecret, nowSeconds
    }).valid === true;
  }
  if (typeof legacySignature !== "string" || !/^[a-f0-9]{128}$/i.test(legacySignature)) return false;
  return verifyPaystackWebhookSignature({
    rawBody, legacySignature, apiSecret: liveSecret
  }).valid === true;
}

module.exports = { verifyLivePaystackWebhook };
