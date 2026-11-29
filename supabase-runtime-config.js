(function (root) {
  "use strict";

  const PAYMENT_PREVIEW_PROJECT_REF = "dkslrhxristaoenngegx";
  const PRODUCTION_PROJECT_REF = "cypbjzbagezdelmemuhb";
  let configPromise = null;

  async function load() {
    if (!configPromise) {
      configPromise = fetch("/api/storefront-config", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { Accept: "application/json" },
      }).then(async response => {
        let config = null;
        try { config = await response.json(); } catch {}
        if (!response.ok) throw new Error("StoreNest database configuration is unavailable.");
        validate(config);
        return Object.freeze({ url: config.url, publishableKey: config.publishableKey, environment: config.environment });
      }).catch(error => {
        configPromise = null;
        throw error;
      });
    }
    return configPromise;
  }

  function validate(config) {
    if (!config || typeof config !== "object" || typeof config.url !== "string"
        || typeof config.publishableKey !== "string" || config.publishableKey.startsWith("sb_secret_")) {
      throw new Error("StoreNest database configuration is invalid.");
    }
    const url = new URL(config.url);
    if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash || url.port) {
      throw new Error("StoreNest database endpoint is invalid.");
    }
    const projectRef = url.hostname.split(".")[0];
    const isPaymentPreview = location.hostname.includes("git-feat-paystack-card-");
    if (isPaymentPreview) {
      if (config.environment !== "payment-preview" || projectRef !== PAYMENT_PREVIEW_PROJECT_REF) {
        throw new Error("Payment Preview is blocked from production data.");
      }
    } else if (config.environment === "payment-preview") {
      if (projectRef !== PAYMENT_PREVIEW_PROJECT_REF) throw new Error("Payment Preview database is invalid.");
    } else if (config.environment === "production") {
      if (projectRef !== PRODUCTION_PROJECT_REF) throw new Error("Production database configuration is invalid.");
    } else {
      throw new Error("StoreNest database environment is not allowed.");
    }
    if (!/^(?:sb_publishable_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9._-]+)$/.test(config.publishableKey)) {
      throw new Error("StoreNest public database key is invalid.");
    }
  }

  root.StoreNestSupabaseRuntime = Object.freeze({ get: load });
})(window);
