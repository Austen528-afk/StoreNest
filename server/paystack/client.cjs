"use strict";

const API_BASE = "https://api.paystack.co";
const DEVELOPMENT_BRANCH = "feat/paystack-card-payments";
const { parsePaystackJson } = require("../../payments/paystack-provider-json.cjs");

function assertTestOnlyEnvironment(env = process.env) {
  const secret = env.PAYSTACK_SECRET_KEY;
  if (env.PAYSTACK_TEST_MODE !== "true") throw new Error("Paystack test mode is not explicitly enabled");
  if (typeof secret !== "string" || !secret.startsWith("sk_test_")) {
    throw new Error("A Paystack test secret key is required");
  }
  if (env.VERCEL_ENV === "production" || (!env.VERCEL_ENV && env.NODE_ENV === "production")) {
    throw new Error("Paystack test client is disabled in production");
  }
  const deployedBranch = env.VERCEL_GIT_COMMIT_REF;
  const localBranch = env.STORENEST_PAYMENT_BRANCH;
  if (deployedBranch && ![DEVELOPMENT_BRANCH, "feat/paystack-main-integration"].includes(deployedBranch)) {
    throw new Error("Paystack test client is restricted to the payment development branch");
  }
  if (!deployedBranch && ![DEVELOPMENT_BRANCH, "feat/paystack-main-integration"].includes(localBranch)) {
    throw new Error("Set STORENEST_PAYMENT_BRANCH to the payment development branch for local tests");
  }
  if (typeof env.PAYSTACK_PREAUTHORIZATION_APPROVAL_REFERENCE !== "string"
      || !env.PAYSTACK_PREAUTHORIZATION_APPROVAL_REFERENCE.trim()) {
    throw new Error("Paystack South African card preauthorization approval is required before provider calls");
  }
  return secret;
}

function validateReference(reference) {
  if (typeof reference !== "string" || !/^[A-Za-z0-9.=-]{8,100}$/.test(reference)) {
    throw new TypeError("Invalid Paystack reference");
  }
}

function validateAmount(amountCents) {
  if (!Number.isSafeInteger(amountCents) || amountCents < 100) throw new TypeError("Invalid ZAR amount");
}

function assertPreauthorizationRequest(payload, env = process.env) {
  if (!payload || typeof payload !== "object") throw new TypeError("A preauthorization request is required");
  validateReference(payload.reference);
  validateAmount(payload.amount);
  if (payload.currency !== "ZAR") throw new TypeError("Paystack South African preauthorization requires ZAR");
  if (payload.expire_action !== "release" || payload.expire_after_days < 1 || payload.expire_after_days > 7) {
    throw new TypeError("Preauthorization must release on expiry within Paystack's supported period");
  }
  if (env.PAYSTACK_PRICING_POLICY_STATUS !== "confirmed"
      || typeof env.PAYSTACK_PRICING_POLICY_REFERENCE !== "string"
      || !env.PAYSTACK_PRICING_POLICY_REFERENCE.trim()) {
    throw new Error("Paystack pricing remains unresolved; preauthorization initialization is blocked");
  }
  if (typeof env.PAYSTACK_PREAUTHORIZATION_APPROVAL_REFERENCE !== "string"
      || !env.PAYSTACK_PREAUTHORIZATION_APPROVAL_REFERENCE.trim()) {
    throw new Error("Paystack South African card preauthorization approval is required before provider calls");
  }
  const configuredFeeBearer = env.PAYSTACK_PREAUTH_FEE_BEARER;
  if (configuredFeeBearer !== "account"
      || payload.metadata?.pricing_approval_reference !== env.PAYSTACK_PRICING_POLICY_REFERENCE) {
    throw new Error("Preauthorization must use the confirmed pricing policy with Paystack fees charged to the main account");
  }
  const split = payload.split;
  if (payload.bearer !== configuredFeeBearer
      || !split || split.type !== "flat" || split.currency !== "ZAR" || split.bearer_type !== configuredFeeBearer) {
    throw new TypeError("A flat ZAR split with the explicitly confirmed fee bearer is required");
  }
  if (!Array.isArray(split.subaccounts) || split.subaccounts.length !== 1) {
    throw new TypeError("Each preauthorization must contain exactly one business subaccount");
  }
  const share = split.subaccounts[0];
  if (!share || typeof share.subaccount !== "string" || !/^ACCT_[A-Za-z0-9]+$/.test(share.subaccount)) {
    throw new TypeError("Invalid business subaccount");
  }
  if (!Number.isSafeInteger(share.share) || share.share < 0 || share.share > payload.amount) {
    throw new TypeError("Invalid business split share");
  }
  const subtotal = payload.metadata?.goods_subtotal_cents;
  const adjustment = payload.metadata?.approved_customer_price_adjustment_cents;
  const eligiblePlatformAmount = payload.metadata?.storenest_commission_and_recovery_cents;
  const platformGrossAmount = payload.metadata?.expected_platform_gross_share_cents;
  if (!Number.isSafeInteger(subtotal) || subtotal < 100
      || adjustment !== 0
      || payload.amount !== subtotal + adjustment
      || !Number.isSafeInteger(eligiblePlatformAmount) || eligiblePlatformAmount < 0
      || platformGrossAmount !== payload.amount - share.share
      || platformGrossAmount !== eligiblePlatformAmount + adjustment) {
    throw new TypeError("Customer price, platform allocation, and business split do not reconcile");
  }
}

// Provider errors can echo arbitrary submitted values. Keep diagnostic vocabulary
// only, including for codes: a syntactically valid identifier could be a token.
const diagnosticWords = new Set((
  "invalid email address supplied is required missing params parameter parameters " +
  "amount must be a an positive integer number string object array valid format " +
  "transaction reference not found does exist duplicate already used has been " +
  "currency zar supported unsupported metadata callback_url callback url account " +
  "split splits subaccount subaccounts bearer bearer_type type share shares flat " +
  "percentage total sum equal to greater less than or and of the for this value " +
  "preauthorization pre-authorization expire_action expire_after_days release days " +
  "expected received allowed available enabled unavailable on your integration " +
  "authentication authorization unauthorized access denied api key secret"
).split(" "));

function safeProviderMessage(message) {
  if (!message) return null;
  // Bound the input and discard appended detail after a colon or line break.
  const summary = message.slice(0, 512).split(/[:\r\n]/, 1)[0];
  const words = summary.trim().split(/\s+/).slice(0, 32);
  return words.map(word => {
    const plain = word.replace(/[.,;!?]$/, "").toLowerCase();
    return diagnosticWords.has(plain) ? plain : "[redacted]";
  }).join(" ").replace(/(?:\[redacted\] ){1,}\[redacted\]/g, "[redacted]");
}

const splitShareField = "split.subaccounts[0].share";
const validationFields = new Map([
  ["amount", "amount"],
  ["expire_after_days", "expire_after_days"],
  [splitShareField, splitShareField],
  ["split.subaccounts.0.share", splitShareField],
]);

function maximumDiagnostic(message, orderAmount) {
  if (message.length > 192 || /[^\x20-\x7e]/.test(message)) return {};
  const match = /^(["']?)([a-z_][a-z0-9_.\[\]]*)\1 must be less than or equal to (0|[1-9][0-9]{0,8})\.?$/.exec(message);
  const field = match && validationFields.get(match[2]);
  if (!field) return {};

  // Emit only independently known limits, never a number copied from the error.
  let maximum;
  if (field === "expire_after_days") maximum = 7;
  if (field === splitShareField) maximum = orderAmount;
  if (maximum !== undefined && String(maximum) === match[3]) {
    return { validationField: field, validationMaximum: maximum };
  }
  return { validationField: field };
}

const diagnosticCodes = new Set([
  "missing_params", "invalid_params", "invalid_email", "invalid_amount",
  "validation_error", "invalid_key", "invalid_reference", "invalid_split",
  "api_error", "processor_error", "duplicate_reference", "transaction_not_found",
]);

function createPaystackTestClient({ env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 12000 } = {}) {
  const secret = assertTestOnlyEnvironment(env);
  if (typeof fetchImpl !== "function") throw new TypeError("Fetch is unavailable");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 60000) throw new TypeError("Invalid timeout");

  async function request(path, { method = "GET", body } = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${API_BASE}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${secret}`,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
        redirect: "error",
      });
      let payload;
      try { payload = parsePaystackJson(await response.text()); }
      catch { throw new Error(`Paystack returned an unreadable response (${response.status})`); }
      if (!response.ok || payload?.status !== true) {
        // Keep provider diagnostics server-side; never log the response body.
        if (path === "/preauthorization/initialize" || path.startsWith("/preauthorization/verify/")) {
          const message = typeof payload?.message === "string" ? payload.message : "";
          let reason = "provider_rejected";
          if (/invalid (?:api |secret )?key|invalid authorization|unauthorized/i.test(message)) reason = "authentication_rejected";
          else if (/not enabled|not allowed|not available for|not permitted|access denied/i.test(message)) reason = "access_restricted";
          else if (/(reference|transaction|preauthorization|pre-authorization).*(not found|does not exist)|no (transaction|preauthorization) (was )?found/i.test(message)) reason = "reference_not_found";
          else if (/split|subaccount|bearer/i.test(message)) reason = "split_rejected";
          console.warn("Paystack Test Mode response", {
            operation: method === "GET" ? "verify" : "initialize",
            httpStatus: response.status,
            reason,
            providerMessage: safeProviderMessage(message),
            ...(path === "/preauthorization/initialize" && response.status === 400 && payload?.code === "invalid_params"
              ? maximumDiagnostic(message, body.amount) : {}),
            providerCode: payload?.code == null ? null :
              diagnosticCodes.has(payload.code) ? payload.code : "[redacted]",
          });
        }
        throw new Error(`Paystack request failed (${response.status})`);
      }
      return payload;
    } catch (error) {
      if (error?.name === "AbortError") throw new Error("Paystack request timed out");
      if (/^Paystack request failed|^Paystack returned an unreadable response/.test(error?.message ?? "")) throw error;
      throw new Error("Paystack request failed before a verified response was received");
    } finally {
      clearTimeout(timeout);
    }
  }

  return Object.freeze({
    async initializePreauthorization(payload) {
      assertPreauthorizationRequest(payload, env);
      return request("/preauthorization/initialize", { method: "POST", body: payload });
    },
    async capturePreauthorization({ reference, amountCents }) {
      validateReference(reference);
      validateAmount(amountCents);
      return request("/preauthorization/capture", {
        method: "POST",
        body: { reference, amount: amountCents, currency: "ZAR" },
      });
    },
    async releasePreauthorization({ reference }) {
      validateReference(reference);
      return request("/preauthorization/release", { method: "POST", body: { reference } });
    },
    async verifyPreauthorization({ reference }) {
      validateReference(reference);
      return request(`/preauthorization/verify/${encodeURIComponent(reference)}`);
    },
    async verifyTransaction({ idOrReference }) {
      if (typeof idOrReference !== "string" || !/^[A-Za-z0-9._=-]{1,100}$/.test(idOrReference)) {
        throw new TypeError("Invalid Paystack transaction identifier");
      }
      return request(`/transaction/verify/${encodeURIComponent(idOrReference)}`);
    },
    async fetchSubaccount({ subaccountCode }) {
      if (typeof subaccountCode !== "string" || !/^ACCT_[A-Za-z0-9]+$/.test(subaccountCode)) {
        throw new TypeError("Invalid Paystack subaccount code");
      }
      return request(`/subaccount/${encodeURIComponent(subaccountCode)}`);
    },
    async listSettlements({ page = 1, perPage = 50, from, to, subaccountId, status } = {}) {
      validatePage(page, perPage);
      const query = new URLSearchParams({ page: String(page), perPage: String(perPage) });
      if (from) query.set("from", requireTimestamp(from));
      if (to) query.set("to", requireTimestamp(to));
      if (status !== undefined) {
        if (!["pending", "success", "failed"].includes(status)) throw new TypeError("Invalid settlement status");
        query.set("status", status);
      }
      if (subaccountId !== undefined) {
        if (subaccountId !== "none" && !/^\d+$/.test(String(subaccountId))) throw new TypeError("Invalid Paystack subaccount id");
        query.set("subaccount", String(subaccountId));
      }
      return request(`/settlement?${query.toString()}`);
    },
    async listSettlementTransactions({ settlementId, page = 1, perPage = 100 }) {
      if (!/^[A-Za-z0-9_-]+$/.test(String(settlementId ?? ""))) throw new TypeError("Invalid settlement id");
      validatePage(page, perPage);
      return request(`/settlement/${encodeURIComponent(settlementId)}/transactions?page=${page}&perPage=${perPage}`);
    },
  });
}

function validatePage(page, perPage) {
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(perPage) || perPage < 1 || perPage > 100) {
    throw new TypeError("Invalid settlement page");
  }
}

function requireTimestamp(value) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new TypeError("Invalid settlement timestamp");
  return value;
}

module.exports = { createPaystackTestClient, assertTestOnlyEnvironment, assertPreauthorizationRequest };
