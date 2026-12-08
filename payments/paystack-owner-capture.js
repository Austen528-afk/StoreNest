(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.StoreNestOwnerCardCapture = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  function createOwnerCardCapture({ client, fetchImpl } = {}) {
    if (!client?.auth || typeof client.auth.getSession !== "function") {
      throw new TypeError("A business-owner Supabase client is required");
    }
    if (typeof fetchImpl !== "function") throw new TypeError("Fetch is required");

    async function status(orderId) {
      const result = await request(`/api/paystack/status?orderId=${encodeURIComponent(requireOrderId(orderId))}`, "GET");
      if (result.orderId !== orderId || result.paymentMethod !== "card") {
        throw new Error("Card payment status response is invalid.");
      }
      return Object.freeze({
        orderId,
        orderStatus: String(result.orderStatus || ""),
        paymentState: String(result.paymentState || ""),
        settlementState: String(result.settlementState || ""),
      });
    }

    async function requestCapture(orderId) {
      const id = requireOrderId(orderId);
      const result = await request("/api/paystack/capture", "POST", { orderId: id }, { allowCaptureConflict: true });
      if (result.orderId !== id || typeof result.requested !== "boolean") {
        throw new Error("Card capture response is invalid.");
      }
      return Object.freeze({
        orderId: id,
        requested: result.requested,
        decision: typeof result.decision === "string" ? result.decision : null,
        providerStatus: typeof result.providerStatus === "string" ? result.providerStatus : null,
        settlementStatus: typeof result.settlementStatus === "string" ? result.settlementStatus : null,
      });
    }

    async function request(url, method, body, { allowCaptureConflict = false } = {}) {
      const { data, error } = await client.auth.getSession();
      const token = data?.session?.access_token;
      if (error || typeof token !== "string" || token.length < 20 || token.length > 8192) {
        throw new Error("Sign in again to check or capture this card order.");
      }
      const response = await fetchImpl(url, {
        method,
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      let payload = null;
      try { payload = await response.json(); } catch {}
      if (allowCaptureConflict && response.status === 409
          && payload && ["duplicate", "not_eligible"].includes(payload.decision)) return payload;
      if (!response.ok) throw new Error("Card payment operation is unavailable or remains unconfirmed.");
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("Card payment service returned an invalid response.");
      }
      return payload;
    }

    return Object.freeze({ status, requestCapture });
  }

  function requireOrderId(value) {
    const id = String(value || "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      throw new TypeError("Invalid card order id");
    }
    return id;
  }

  return Object.freeze({ createOwnerCardCapture });
});
