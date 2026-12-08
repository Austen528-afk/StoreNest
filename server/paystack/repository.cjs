"use strict";

const PRODUCTION_SUPABASE_PROJECT = "cypbjzbagezdelmemuhb";
const PAYMENT_PREVIEW_SUPABASE_PROJECT = "dkslrhxristaoenngegx";

class PaymentRepositoryError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "PaymentRepositoryError";
    this.status = status;
  }
}

function requireUuid(value, label = "identifier") {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new TypeError(`Invalid ${label}`);
  }
  return value;
}

function assertIsolatedSupabaseEnvironment(env = process.env) {
  const urlValue = env.STORENEST_PAYMENT_SUPABASE_URL;
  const publishableKey = env.STORENEST_PAYMENT_SUPABASE_PUBLISHABLE_KEY;
  const serviceKey = env.STORENEST_PAYMENT_SUPABASE_SERVICE_ROLE_KEY;
  if (!urlValue || !publishableKey || !serviceKey) {
    throw new Error("Payment endpoints require isolated Supabase Preview credentials");
  }
  let url;
  try { url = new URL(urlValue); } catch { throw new Error("Payment Supabase URL is invalid"); }
  const projectRef = url.hostname.split(".")[0];
  if (url.protocol !== "https:" || url.hostname !== `${PAYMENT_PREVIEW_SUPABASE_PROJECT}.supabase.co`
      || projectRef === PRODUCTION_SUPABASE_PROJECT) {
    throw new Error("Payment endpoints can connect only to the isolated payment test project");
  }
  if (env.VERCEL_ENV !== "preview" || !["feat/paystack-card-payments", "feat/paystack-main-integration"].includes(env.VERCEL_GIT_COMMIT_REF)) {
    throw new Error("Payment database access is restricted to the payment feature branch Preview");
  }
  if (publishableKey === serviceKey || publishableKey.startsWith("sb_secret_")) {
    throw new Error("Payment database credentials are invalid");
  }
  return Object.freeze({ url: url.origin, publishableKey, serviceKey });
}

function createPaymentRepository({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  return createPaymentRepositoryWithConfig({ config: assertIsolatedSupabaseEnvironment(env), fetchImpl });
}

// Internal shared implementation. Production callers must validate their
// independent credentials first; the normal Preview factory stays unchanged.
function createPaymentRepositoryWithConfig({ config, fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("Fetch is unavailable");
  if (!config || typeof config.url !== "string" || typeof config.publishableKey !== "string" ||
      typeof config.serviceKey !== "string") throw new Error("Verified payment repository configuration required");

  async function request(path, { method = "GET", body, authToken, usePublishableKey = false } = {}) {
    const apiKey = usePublishableKey ? config.publishableKey : config.serviceKey;
    const bearer = authToken ?? (usePublishableKey || config.serviceKey.startsWith("sb_secret_")
      ? null : config.serviceKey);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetchImpl(`${config.url}${path}`, {
        method,
        headers: {
          apikey: apiKey,
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: controller.signal,
      });
      const text = await response.text();
      let payload = null;
      if (text) {
        try { payload = JSON.parse(text); } catch { throw new PaymentRepositoryError(502, "Payment database returned an unreadable response"); }
      }
      if (!response.ok) {
        const status = response.status === 401 || response.status === 403 ? 503 : 502;
        throw new PaymentRepositoryError(status, "Payment database operation failed");
      }
      return payload;
    } catch (error) {
      if (error instanceof PaymentRepositoryError) throw error;
      if (error?.name === "AbortError") throw new PaymentRepositoryError(504, "Payment database operation timed out");
      throw new PaymentRepositoryError(502, "Payment database is temporarily unavailable");
    } finally {
      clearTimeout(timeout);
    }
  }

  function rpc(name, args) {
    return request(`/rest/v1/rpc/${name}`, { method: "POST", body: args });
  }

  async function readRows(table, filters, select) {
    const query = new URLSearchParams({ select, ...filters });
    const result = await request(`/rest/v1/${table}?${query.toString()}`);
    if (!Array.isArray(result)) throw new PaymentRepositoryError(502, "Payment database returned an invalid row set");
    return result;
  }

  async function readAttempt(name, args) {
    const result = await rpc(name, args);
    if (!Array.isArray(result)) throw new PaymentRepositoryError(502, "Payment ledger returned an invalid result");
    return result[0] ?? null;
  }

  return Object.freeze({
    async authenticateUser(accessToken) {
      if (typeof accessToken !== "string" || accessToken.length < 20 || accessToken.length > 8192) return null;
      try {
        const user = await request("/auth/v1/user", { authToken: accessToken, usePublishableKey: true });
        if (!user || typeof user.id !== "string" || !user.email) return null;
        return Object.freeze({ id: requireUuid(user.id, "user id"), email: String(user.email) });
      } catch (error) {
        if (error instanceof PaymentRepositoryError && [502, 504].includes(error.status)) throw error;
        return null;
      }
    },

    async getOrderForActor(orderId, userId) {
      requireUuid(orderId, "order id");
      requireUuid(userId, "user id");
      const orders = await readRows("storefront_orders", {
        id: `eq.${orderId}`,
      }, "id,business_id,customer_user_id,payment_method,payment_status,status,subtotal");
      const order = orders[0];
      if (!order) return null;
      const customersOrder = order.customer_user_id === userId;
      const businesses = await readRows("businesses", {
        id: `eq.${order.business_id}`,
      }, "id,owner_id,slug");
      const business = businesses[0];
      const businessOwner = business?.owner_id === userId;
      if (!customersOrder && !businessOwner) return null;
      return Object.freeze({
        ...order,
        actorRole: customersOrder ? "customer" : "business_owner",
        businessOwnerUserId: business?.owner_id ?? null,
        businessSlug: business?.slug ?? null,
      });
    },

    async getCustomerOrder(orderId, customerUserId) {
      const order = await this.getOrderForActor(orderId, customerUserId);
      if (!order || order.actorRole !== "customer") return null;
      return order;
    },

    async getBusinessOrder(orderId, businessOwnerUserId) {
      const order = await this.getOrderForActor(orderId, businessOwnerUserId);
      if (!order || order.actorRole !== "business_owner") return null;
      return order;
    },

    async getCardAttemptByReference(reference) {
      const row = await readAttempt("storenest_payment_get_attempt_by_reference", { p_reference: reference });
      return mapAttempt(row);
    },

    async getCardAttemptByOrderId(orderId) {
      requireUuid(orderId, "order id");
      const row = await readAttempt("storenest_payment_get_attempt_by_order", { p_order_id: orderId });
      return mapAttempt(row);
    },

    async createCardPaymentAttempt({ orderId, reference, customerPriceAdjustmentCents, pricingPolicyReference }) {
      const row = await readAttempt("storenest_payment_create_attempt", {
        p_order_id: requireUuid(orderId, "order id"),
        p_provider_reference: reference,
        p_customer_price_adjustment_cents: customerPriceAdjustmentCents,
        p_pricing_policy_reference: pricingPolicyReference,
      });
      return row ? Object.freeze({
        paymentAttemptId: row.payment_attempt_id,
        reference: row.provider_reference,
        amountCents: Number(row.amount_cents),
        orderSubtotalCents: Number(row.order_subtotal_cents),
        customerPriceAdjustmentCents: Number(row.customer_price_adjustment_cents),
        currentCommissionCents: Number(row.current_store_commission_cents),
        recoveredFeeCents: Number(row.recovered_fee_cents),
        platformShareCents: Number(row.platform_settlement_cents),
        businessShareCents: Number(row.business_settlement_cents),
        subaccountCode: row.business_subaccount_code,
      }) : null;
    },

    async recordCardFundsReserved({ reference, eventId, amountCents, currency, expiresAt, evidenceSha256 }) {
      return readAttempt("storenest_payment_record_funds_reserved", {
        p_provider_reference: reference, p_provider_event_id: eventId,
        p_amount_cents: amountCents, p_currency: currency,
        p_expires_at: expiresAt, p_evidence_sha256: evidenceSha256,
      });
    },

    async claimCaptureForCompletedCollection(orderId) {
      const row = await readAttempt("storenest_payment_claim_capture", { p_order_id: requireUuid(orderId, "order id") });
      if (!row) return null;
      return Object.freeze({
        decision: row.decision,
        captureAttemptId: row.capture_attempt_id,
        paymentAttemptId: row.payment_attempt_id,
        reference: row.provider_reference,
        amountCents: Number(row.amount_cents),
        authorizationExpiresAt: row.authorization_expires_at,
      });
    },

    async recordCaptureProviderResponse(captureAttemptId, response, claim) {
      const data = response?.data;
      const providerStatus = normalizeCaptureStatus(data?.status);
      const amount = Number(data?.captured_amount ?? data?.amount);
      const transactionId = data?.transaction_id ?? data?.id;
      const eventId = data?.id != null ? `api:${data.id}` : `api:${captureAttemptId}:${providerStatus}`;
      return this.recordCardCaptureResult({
        captureAttemptId,
        eventId,
        transactionId: transactionId == null ? null : String(transactionId),
        reference: String(data?.reference ?? ""),
        amountCents: amount,
        currency: String(data?.currency ?? ""),
        providerStatus,
        evidenceSha256: sha256(JSON.stringify(response)),
      });
    },

    async recordCardCaptureResult({ captureAttemptId, eventId, transactionId, reference, amountCents, currency, providerStatus, evidenceSha256 }) {
      return readAttempt("storenest_payment_record_capture_result", {
        p_capture_attempt_id: requireUuid(captureAttemptId, "capture attempt id"),
        p_provider_event_id: eventId,
        p_provider_transaction_id: transactionId,
        p_provider_reference: reference,
        p_captured_amount_cents: amountCents,
        p_currency: currency,
        p_provider_status: providerStatus,
        p_evidence_sha256: evidenceSha256,
      });
    },

    async recordCaptureTransportUncertainty(captureAttemptId) {
      return readAttempt("storenest_payment_record_capture_uncertainty", {
        p_capture_attempt_id: requireUuid(captureAttemptId, "capture attempt id"),
        p_transport_outcome: "unknown",
      });
    },

    async recordCardAuthorizationRelease({ paymentAttemptId, eventId, reference, amountCents, currency, evidenceSha256 }) {
      return readAttempt("storenest_payment_record_authorization_release", {
        p_payment_attempt_id: requireUuid(paymentAttemptId, "payment attempt id"),
        p_provider_event_id: eventId, p_provider_reference: reference,
        p_amount_cents: amountCents, p_currency: currency, p_evidence_sha256: evidenceSha256,
      });
    },

    async recordCardResolution({ paymentAttemptId, eventId, reference, resolution, amountCents, currency, evidenceSha256 }) {
      return readAttempt("storenest_payment_record_resolution", {
        p_payment_attempt_id: requireUuid(paymentAttemptId, "payment attempt id"),
        p_provider_event_id: eventId, p_provider_reference: reference,
        p_resolution: resolution, p_amount_cents: amountCents,
        p_currency: currency, p_evidence_sha256: evidenceSha256,
      });
    },

    async recordCardReleaseFailure({ paymentAttemptId, eventId, reference, amountCents, currency, evidenceSha256 }) {
      return readAttempt("storenest_payment_record_release_failure", {
        p_payment_attempt_id: requireUuid(paymentAttemptId, "payment attempt id"),
        p_provider_event_id: eventId, p_provider_reference: reference,
        p_amount_cents: amountCents, p_currency: currency, p_evidence_sha256: evidenceSha256,
      });
    },

    async recordSettlementConfirmation(input) {
      if (!input || typeof input !== "object") throw new TypeError("Settlement evidence is required");
      return readAttempt("storenest_payment_record_settlement_confirmation", {
        p_payment_attempt_id: requireUuid(input.paymentAttemptId, "payment attempt id"),
        p_provider_event_id: input.eventId,
        p_provider_reference: input.reference,
        p_provider_transaction_id: input.transactionId,
        p_capture_amount_cents: input.captureAmountCents,
        p_currency: input.currency,
        p_platform_gross_share_cents: input.platformGrossShareCents,
        p_business_gross_share_cents: input.businessGrossShareCents,
        p_platform_net_settlement_cents: input.platformNetSettlementCents,
        p_business_net_settlement_cents: input.businessNetSettlementCents,
        p_reported_processor_fee_cents: input.reportedProcessorFeeCents,
        p_platform_settlement_id: input.platformSettlementId,
        p_platform_settlement_status: input.platformSettlementStatus,
        p_business_settlement_id: input.businessSettlementId,
        p_business_settlement_status: input.businessSettlementStatus,
        p_business_subaccount_code: input.businessSubaccountCode,
        p_evidence_sha256: input.evidenceSha256,
      });
    },

    async recordSettlementFailure(input) {
      if (!input || typeof input !== "object") throw new TypeError("Settlement failure evidence is required");
      return readAttempt("storenest_payment_record_settlement_failure", {
        p_payment_attempt_id: requireUuid(input.paymentAttemptId, "payment attempt id"),
        p_provider_event_id: input.eventId,
        p_provider_reference: input.reference,
        p_provider_transaction_id: input.transactionId,
        p_failure_scope: input.failureScope,
        p_amount_cents: input.amountCents,
        p_currency: input.currency,
        p_evidence_sha256: input.evidenceSha256,
      });
    },
  });
}

function mapAttempt(row) {
  if (!row) return null;
  return Object.freeze({
    paymentAttemptId: row.payment_attempt_id,
    captureAttemptId: row.capture_attempt_id ?? null,
    captureState: row.capture_state ?? null,
    orderId: row.order_id,
    reference: row.provider_reference,
    paymentState: row.payment_state,
    settlementState: row.settlement_state,
    amountCents: Number(row.payment_amount_cents),
    orderSubtotalCents: Number(row.order_subtotal_cents),
    customerPriceAdjustmentCents: Number(row.customer_price_adjustment_cents),
    currentCommissionCents: Number(row.current_store_commission_cents),
    recoveredFeeCents: Number(row.recovered_fee_cents),
    platformShareCents: Number(row.expected_platform_share_cents),
    businessShareCents: Number(row.expected_business_share_cents),
    subaccountCode: row.business_subaccount_code,
    authorizationExpiresAt: row.authorization_expires_at,
    providerTransactionId: row.provider_transaction_id,
    capturedAt: row.captured_at ?? null,
  });
}

function normalizeCaptureStatus(status) {
  if (status === "success" || status === "captured") return "captured";
  if (status === "ongoing") return "ongoing";
  if (status === "failed" || status === "capture_failed") return "failed";
  throw new PaymentRepositoryError(502, "Paystack returned an unrecognized capture status");
}

function sha256(value) {
  return require("node:crypto").createHash("sha256").update(value).digest("hex");
}

module.exports = {
  PaymentRepositoryError,
  assertIsolatedSupabaseEnvironment,
  createPaymentRepository,
  createPaymentRepositoryWithConfig,
  normalizeCaptureStatus,
  requireUuid,
};
