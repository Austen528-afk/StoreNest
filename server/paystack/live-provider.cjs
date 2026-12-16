"use strict";

// Paystack Live Mode *initialization only*. No public route imports this file.
// No capture, release, settlement, or retry methods are exported.
const { assertLiveConfiguration } = require("./live-configuration.cjs");
const { assertPreauthorizationRequest } = require("./client.cjs");

function createLivePilotProvider({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  assertLiveConfiguration(env);
  if (env.STORENEST_LIVE_PILOT_ENABLED !== "true") throw new Error("Live pilot disabled");
  if (typeof fetchImpl !== "function") throw new TypeError("Fetch unavailable");
  const subaccount = env.STORENEST_LIVE_PILOT_SUBACCOUNT_CODE;
  if (typeof subaccount !== "string" || !/^ACCT_[A-Za-z0-9]+$/.test(subaccount)) {
    throw new Error("A verified DINOS live subaccount is required");
  }
  const pricingReference = env.PAYSTACK_LIVE_PRICING_POLICY_REFERENCE;
  if (typeof pricingReference !== "string" || !pricingReference.trim()) {
    throw new Error("Approved live pricing policy required");
  }
  const validationEnv = {
    PAYSTACK_PRICING_POLICY_STATUS: "confirmed",
    PAYSTACK_PRICING_POLICY_REFERENCE: pricingReference,
    PAYSTACK_PREAUTHORIZATION_APPROVAL_REFERENCE: env.PAYSTACK_LIVE_PREAUTHORIZATION_APPROVAL_REFERENCE,
    PAYSTACK_PREAUTH_FEE_BEARER: "account",
  };
  return Object.freeze({
    async initializePreauthorization(payload) {
      assertPreauthorizationRequest(payload, validationEnv);
      if (![1000, 2000].includes(payload.amount) ||
          payload.split.subaccounts[0].subaccount !== subaccount ||
          payload.metadata?.business_id !== env.STORENEST_LIVE_PILOT_BUSINESS_ID ||
          payload.metadata?.expected_platform_gross_share_cents !== payload.amount / 20 ||
          payload.split.subaccounts[0].share !== payload.amount * 19 / 20) {
        throw new Error("Payment is outside the DINOS pilot and 95/5 allocation");
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const response = await fetchImpl("https://api.paystack.co/preauthorization/initialize", {
          method: "POST", redirect: "error", signal: controller.signal,
          headers: {
            "Authorization": "Bearer " + env.PAYSTACK_LIVE_SECRET_KEY,
            "Content-Type": "application/json", "Accept": "application/json"
          },
          body: JSON.stringify(payload)
        });
        if (!response?.ok) throw new Error("Paystack live initialization rejected");
        const body = await response.text();
        if (Buffer.byteLength(body) > 65536) throw new Error("Paystack response too large");
        let parsed;
        try { parsed = JSON.parse(body); } catch { throw new Error("Invalid Paystack live response"); }
        if (parsed?.status !== true || parsed?.data?.reference !== payload.reference ||
            typeof parsed?.data?.authorization_url !== "string" ||
            !/^https:\/\/checkout\.paystack\.com\//.test(parsed.data.authorization_url)) {
          throw new Error("Unverified Paystack live initialization");
        }
        return Object.freeze({
          status: true,
          data: Object.freeze({
            reference: parsed.data.reference,
            authorization_url: parsed.data.authorization_url
          })
        });
      } catch (error) {
        if (error?.name === "AbortError") throw new Error("Paystack initialization outcome uncertain; reconcile reference before retry");
        throw error;
      } finally {
        clearTimeout(timeout);
      }
    }
  });
}

module.exports = { createLivePilotProvider };
