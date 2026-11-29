(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.StoreNestCardCheckout = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const STORAGE_KEY = "storenest:card-checkout:v1";
  const ACTIVE_STATES = new Set(["awaiting_authorization", "authorized", "funds_reserved"]);
  const FAILED_STATES = new Set([
    "payment_failed", "authorization_released", "abandoned", "expired", "cancelled",
    "capture_failed", "disputed", "chargeback", "refunded",
  ]);

  function createCardCheckoutFlow({ client, fetchImpl, storage, redirect } = {}) {
    if (!client?.auth || typeof client.auth.getSession !== "function") throw new TypeError("A customer Supabase client is required");
    if (typeof fetchImpl !== "function") throw new TypeError("Fetch is required");
    if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") throw new TypeError("Session storage is required");
    const navigate = typeof redirect === "function" ? redirect : url => {
      if (typeof window === "undefined") throw new Error("Browser navigation is unavailable.");
      window.location.assign(url);
    };

    function hasPending() { return Boolean(readPending()); }

    async function start({ orders, context = {} } = {}) {
      if (hasPending()) throw new Error("A card checkout is already pending.");
      if (!Array.isArray(orders) || orders.length < 1 || orders.length > 20) throw new TypeError("Invalid card order list");
      const safeOrders = orders.map(order => normalizeOrder(order));
      const distinct = new Set(safeOrders.map(order => order.id));
      if (distinct.size !== safeOrders.length) throw new TypeError("Duplicate card order");
      savePending({ version: 1, context: sanitizeContext(context), orders: safeOrders });
      return startNext();
    }

    async function resume() {
      const pending = readPending();
      if (!pending) return null;
      const token = await getAccessToken();
      for (const order of pending.orders) {
        if (order.state !== "awaiting_authorization") continue;
        const status = await request(`/api/paystack/status?orderId=${encodeURIComponent(order.id)}`, {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
        });
        const state = String(status?.paymentState || "");
        if (state === "funds_reserved") order.state = "funds_reserved";
        else if (FAILED_STATES.has(state)) order.state = state;
        else if (state === "not_started") order.state = "queued";
        else if (ACTIVE_STATES.has(state) || state === "not_started") {
          savePending(pending);
          return { state: "waiting", orderId: order.id, businessName: order.businessName };
        } else {
          savePending(pending);
          return { state: "waiting", orderId: order.id, businessName: order.businessName };
        }
      }
      savePending(pending);
      return startNext();
    }

    async function startNext() {
      const pending = readPending();
      if (!pending) return null;
      const next = pending.orders.find(order => order.state === "queued");
      if (next) {
        const token = await getAccessToken();
        const result = await request("/api/paystack/initialize", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ orderId: next.id }),
        });
        if (result?.orderId !== next.id || typeof result.authorizationUrl !== "string"
            || !isPaystackUrl(result.authorizationUrl) || result.paymentState !== "awaiting_authorization") {
          throw new Error("Card authorization response is invalid.");
        }
        next.state = "awaiting_authorization";
        next.reference = typeof result.reference === "string" ? result.reference : "";
        next.authorizationUrl = result.authorizationUrl;
        savePending(pending);
        navigate(result.authorizationUrl);
        return { state: "authorize", orderId: next.id, businessName: next.businessName };
      }

      if (pending.orders.some(order => order.state === "awaiting_authorization" || order.state === "queued")) {
        return { state: "waiting" };
      }

      const token = await getAccessToken();
      const results = await Promise.all(pending.orders.map(async order => {
        let collectionPin = "";
        if (order.state === "funds_reserved") {
          try {
            const result = await client.rpc("get_storefront_order_collection_pin", { p_order_id: order.id });
            if (!result.error && /^[0-9]{6}$/.test(String(result.data || ""))) collectionPin = String(result.data);
          } catch { /* The customer can reload My Orders to retrieve a reserved order's PIN. */ }
        }
        return Object.freeze({
          id: order.id,
          token: order.trackingToken,
          businessId: order.businessId,
          businessName: order.businessName,
          paymentState: order.state,
          collectionPin,
        });
      }));
      try { storage.removeItem(STORAGE_KEY); } catch {}
      return Object.freeze({ state: "complete", orders: results, context: pending.context });
    }

    async function getAccessToken() {
      const { data, error } = await client.auth.getSession();
      const token = data?.session?.access_token;
      if (error || typeof token !== "string" || token.length < 20) throw new Error("Sign in again to continue card checkout.");
      return token;
    }

    async function request(url, options) {
      const response = await fetchImpl(url, {
        credentials: "same-origin", cache: "no-store", redirect: "error", ...options,
      });
      let body = null;
      try { body = await response.json(); } catch {}
      if (!response.ok) throw new Error(body?.error || "Card payment could not be confirmed.");
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Card payment service returned an invalid response.");
      return body;
    }

    function readPending() {
      try {
        const value = JSON.parse(storage.getItem(STORAGE_KEY) || "null");
        if (!value || value.version !== 1 || !Array.isArray(value.orders) || !value.orders.length) return null;
        return value;
      } catch { return null; }
    }

    function savePending(value) {
      try { storage.setItem(STORAGE_KEY, JSON.stringify(value)); }
      catch { throw new Error("This browser could not safely save the pending card checkout."); }
    }

    return Object.freeze({ start, resume, hasPending });

    function normalizeOrder(order) {
      const id = String(order?.id || "");
      const businessId = String(order?.businessId || "");
      const trackingToken = String(order?.trackingToken || "");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
          || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(businessId)
          || !/^[0-9a-f-]{20,80}$/i.test(trackingToken)) throw new TypeError("Invalid card order identity");
      return {
        id, businessId, trackingToken,
        businessName: String(order?.businessName || "Store").slice(0, 120),
        businessSlug: /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(order?.businessSlug || "")) ? String(order.businessSlug) : "",
        state: "queued", reference: "", authorizationUrl: "",
      };
    }

    function sanitizeContext(context) {
      return {
        multiStore: context?.multiStore === true,
        selectedBasketIdentities: Array.isArray(context?.selectedBasketIdentities)
          ? context.selectedBasketIdentities.slice(0, 100).map(value => String(value).slice(0, 500)) : [],
      };
    }
  }

  function isPaystackUrl(value) {
    try { const url = new URL(value); return url.protocol === "https:" && url.hostname === "checkout.paystack.com"; }
    catch { return false; }
  }

  return Object.freeze({ STORAGE_KEY, createCardCheckoutFlow, isPaystackUrl });
});
