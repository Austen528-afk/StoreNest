"use strict";

// Pure validation helper: never processes, acknowledges, or records a payment.
// The live webhook endpoint must be added only after production migration and
// reconciliation readiness. Paystack signs x-paystack-signature with HMAC-SHA512
// using the account's live secret key.
const { assertLiveConfiguration } = require("./live-configuration.cjs");
const { verifyPaystackWebhookSignature } = require("../../payments/paystack-exchange-release.cjs");

function verifyLiveWebhook({ rawBody, signature, env = process.env }) {
  assertLiveConfiguration(env);
  if (!Buffer.isBuffer(rawBody) || rawBody.length === 0 || rawBody.length > 1024 * 1024) {
    return Object.freeze({ valid: false });
  }
  // Do not accept the separately supported test-mode Paystack-Signature format.
  const result = verifyPaystackWebhookSignature({
    rawBody,
    legacySignature: signature,
    apiSecret: env.PAYSTACK_LIVE_SECRET_KEY,
  });
  return Object.freeze({ valid: result.valid && result.method === "x-paystack-signature" });
}

module.exports = { verifyLiveWebhook };
