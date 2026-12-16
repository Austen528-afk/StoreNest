"use strict";
const { inspectMerchantConfig } = require("./merchant-config.cjs");

// Modeled on EFTsecure's WooCommerce client. No origin or network transport
// until Callpay's test environment and response contract are established.
// Only a trusted server adapter may receive the authorization header.
async function checkSandboxLookup({ env, transactionId, transport }) {
  const outcome = status => Object.freeze({ status, apiVerified: false, paymentsEnabled: false });
  const config = inspectMerchantConfig(env ?? {});
  if (config.status !== "sandbox_fields_present") return outcome("configuration_blocked");
  if (typeof transactionId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(transactionId)) {
    return outcome("invalid_test_id");
  }
  if (typeof transport !== "function") return outcome("transport_unconfigured");

  const username = env.STORENEST_CALLPAY_SANDBOX_API_USERNAME;
  const password = env.STORENEST_CALLPAY_SANDBOX_API_PASSWORD;
  const authorization = "Basic " + Buffer.from(username + ":" + password).toString("base64");
  try {
    const response = await transport({
      method: "GET",
      path: "/api/v1/gateway-transaction/" + transactionId,
      headers: new Headers({ Authorization: authorization, Accept: "application/json" }),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10000)
    });
    if (response?.redirected) return outcome("redirect_blocked");
    switch (response?.status) {
      case 401: case 403: return outcome("access_denied");
      case 404: return outcome("not_found");
      case 429: return outcome("rate_limited");
      case 200: return outcome("response_unverified");
      default: return outcome("unexpected_response");
    }
  } catch {
    return outcome("transport_error");
  }
}
module.exports = { checkSandboxLookup };
