"use strict";

// Ozow One API client foundation. Deliberately NOT wired to a public route or checkout.
// Customer amounts/references must come from authenticated, server-validated orders.
const API_BASE = Object.freeze({
  staging: "https://stagingone.ozow.com/v1",
  production: "https://one.ozow.com/v1"
});

function createOzowClient({ environment = "production", clientId, clientSecret, siteCode, fetchImpl = globalThis.fetch } = {}) {
  if (!Object.prototype.hasOwnProperty.call(API_BASE, environment)) throw new Error("Invalid Ozow environment");
  if (![clientId, clientSecret, siteCode].every(value => typeof value === "string" && value.trim())) {
    throw new Error("Ozow server credentials are not configured");
  }
  if (typeof fetchImpl !== "function") throw new Error("A fetch implementation is required");
  const base = API_BASE[environment];

  async function request(path, { body, token, idempotencyKey, formEncoded = false } = {}) {
    const headers = { "Content-Type": formEncoded ? "application/x-www-form-urlencoded" : "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    const response = await fetchImpl(base + path, {
      method: "POST",
      headers,
      body: formEncoded ? new URLSearchParams(body).toString() : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15000)
    });
    // Do not log response body: it may include account or customer information.
    if (!response.ok) throw new Error("Ozow request failed (HTTP " + response.status + ")");
    return response.json();
  }

  async function getToken() {
    const result = await request("/token", {
      formEncoded: true,
      body: {
        client_id: clientId,
        client_secret: clientSecret,
        scope: "payments",
        grant_type: "client_credentials"
      }
    });
    if (!result || typeof result.access_token !== "string" || !result.access_token) {
      throw new Error("Ozow did not return an access token");
    }
    return result.access_token;
  }

  async function createPayment({ amountCents, merchantReference, idempotencyKey, returnUrl, expireAt }) {
    if (!Number.isSafeInteger(amountCents) || amountCents < 1) throw new Error("Invalid amount");
    if (typeof merchantReference !== "string" || !/^[a-zA-Z0-9_-]{1,50}$/.test(merchantReference)) {
      throw new Error("Invalid merchant reference");
    }
    if (typeof idempotencyKey !== "string" || !/^[a-zA-Z0-9_-]{8,128}$/.test(idempotencyKey)) {
      throw new Error("A stable order-specific idempotency key is required");
    }
    if (typeof returnUrl !== "string" || !/^https:\/\//.test(returnUrl)) throw new Error("An HTTPS return URL is required");
    if (!Number.isFinite(Date.parse(expireAt)) || Date.parse(expireAt) <= Date.now()) {
      throw new Error("A future expiry timestamp is required");
    }
    const token = await getToken();
    const data = await request("/payments", {
      token,
      idempotencyKey,
      body: {
        siteCode,
        region: "ZA",
        amount: { currency: "ZAR", value: amountCents / 100 },
        merchantReference,
        returnUrl,
        expireAt
      }
    });
    // Ozow One API returns id/status/redirectUrl at the top level.
    if (!data || typeof data.id !== "string" || typeof data.redirectUrl !== "string") {
      throw new Error("Ozow payment response is incomplete");
    }
    const destination = new URL(data.redirectUrl);
    if (destination.protocol !== "https:" || !(destination.hostname === "ozow.com" || destination.hostname.endsWith(".ozow.com"))) {
      throw new Error("Ozow returned an untrusted checkout URL");
    }
    return { paymentId: data.id, redirectUrl: data.redirectUrl, status: data.status || "Created" };
  }
  return Object.freeze({ createPayment });
}

module.exports = { createOzowClient };
