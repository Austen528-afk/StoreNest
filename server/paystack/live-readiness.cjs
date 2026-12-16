"use strict";

// Internal, read-only production readiness clients. Not attached to a route.
// No ability to initialize, authorize, capture, release or mutate payments.
const { assertLiveConfiguration } = require("./live-configuration.cjs");

const PROVIDER_ORIGIN = "https://api.paystack.co";
const EXPECTED_DB_ORIGIN = "https://cypbjzbagezdelmemuhb.supabase.co";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SUBACCOUNT = /^ACCT_[A-Za-z0-9]+$/;
const REFERENCE = /^[A-Za-z0-9.=_-]{8,100}$/;
const MAX_RESPONSE_BYTES = 65536;

function createLiveReadinessClients({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  assertLiveConfiguration(env);
  if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required");
  const dbOrigin = new URL(env.STORENEST_LIVE_PAYMENT_SUPABASE_URL).origin;
  if (dbOrigin !== EXPECTED_DB_ORIGIN) throw new Error("Unexpected production database");

  async function getJson(url, headers) {
    const target = new URL(url);
    if (![PROVIDER_ORIGIN, EXPECTED_DB_ORIGIN].includes(target.origin)) {
      throw new Error("Unapproved readiness destination");
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetchImpl(target.toString(), {
        method: "GET",
        headers: { Accept: "application/json", ...headers },
        signal: controller.signal,
        redirect: "error"
      });
      if (!response || !response.ok) throw new Error("Readiness lookup failed");
      const body = await response.text();
      if (Buffer.byteLength(body) > MAX_RESPONSE_BYTES) throw new Error("Readiness response too large");
      let result;
      try { result = JSON.parse(body); }
      catch { throw new Error("Invalid readiness response"); }
      return result;
    } finally {
      clearTimeout(timeout);
    }
  }

  return Object.freeze({
    // Not exposed to customers or business owners. Owner membership checks
    // must be implemented before these clients are used in a payment route.
    async inspectDinosBusiness() {
      const url = new URL("/rest/v1/businesses", dbOrigin);
      url.searchParams.set("select", "id,slug");
      url.searchParams.set("slug", "eq.dinos");
      url.searchParams.set("limit", "1");
      const rows = await getJson(url, {
        apikey: env.STORENEST_LIVE_PAYMENT_SUPABASE_SERVICE_ROLE_KEY,
        Authorization: "Bearer " + env.STORENEST_LIVE_PAYMENT_SUPABASE_SERVICE_ROLE_KEY,
      });
      if (!Array.isArray(rows) || rows.length > 1) throw new Error("Invalid business lookup response");
      const row = rows[0];
      if (!row) return Object.freeze({ found: false });
      if (row.slug !== "dinos" || !UUID.test(row.id)) throw new Error("Invalid DINOS business record");
      return Object.freeze({ found: true, businessId: row.id });
    },

    async inspectSubaccount(subaccountCode) {
      if (typeof subaccountCode !== "string" || !SUBACCOUNT.test(subaccountCode)) {
        throw new TypeError("Invalid subaccount code");
      }
      const payload = await getJson(PROVIDER_ORIGIN + "/subaccount/" + encodeURIComponent(subaccountCode), {
        Authorization: "Bearer " + env.PAYSTACK_LIVE_SECRET_KEY,
      });
      if (payload?.status !== true || payload?.data?.subaccount_code !== subaccountCode) {
        throw new Error("Subaccount verification failed");
      }
      return Object.freeze({ verified: true, subaccountCode });
    },

    async inspectPreauthorization(reference) {
      if (typeof reference !== "string" || !REFERENCE.test(reference)) {
        throw new TypeError("Invalid preauthorization reference");
      }
      const payload = await getJson(PROVIDER_ORIGIN + "/preauthorization/verify/" + encodeURIComponent(reference), {
        Authorization: "Bearer " + env.PAYSTACK_LIVE_SECRET_KEY,
      });
      if (payload?.status !== true || payload?.data?.reference !== reference) {
        throw new Error("Preauthorization verification failed");
      }
      // No captured/reserved state should be inferred from a generic HTTP 200.
      return Object.freeze({ verifiedReference: reference });
    },
  });
}

module.exports = { createLiveReadinessClients };
