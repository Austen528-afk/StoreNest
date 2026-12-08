"use strict";

// Production webhook authentication adapter. No payment or database operations.
// Reuses the existing tested raw-body HMAC-SHA512 verifier.
// Paystack's documented x-paystack-signature is signed with the merchant secret key.
const { verifyPaystackWebhookSignature } = require("../../payments/paystack-exchange-release.cjs");

function verifyLivePaystackWebhook({ rawBody, signature, env = process.env } = {}) {
  // Do not turn webhook readiness into payment authorization.
  if (env.VERCEL_ENV !== "production" || env.VERCEL_GIT_COMMIT_REF !== "main" ||
      env.PAYSTACK_PAYMENT_MODE !== "live" || env.PAYSTACK_TEST_MODE === "true") {
    return false;
  }
  const secret = env.PAYSTACK_LIVE_SECRET_KEY;
  if (typeof secret !== "string" || !/^sk_live_[A-Za-z0-9_-]{8,}$/.test(secret)) return false;
  if (!Buffer.isBuffer(rawBody) || rawBody.length === 0 || rawBody.length > 1024 * 1024) return false;
  if (typeof signature !== "string" || !/^[a-f0-9]{128}$/i.test(signature)) return false;
  // Disallow a fallback to the test-mode signer or an unverified parsed JSON body.
  return verifyPaystackWebhookSignature({
    rawBody, legacySignature: signature, apiSecret: secret
  }).valid === true;
}

module.exports = { verifyLivePaystackWebhook };
