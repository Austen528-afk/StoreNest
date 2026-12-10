"use strict";

const crypto = require("node:crypto");
const exchange = require("../../payments/paystack-exchange-release.cjs");
const { PaymentRepositoryError, requireUuid } = require("./repository.cjs");
const { SettlementEvidenceError, reconcileCapturedSettlement } = require("./reconciliation.cjs");

const MAX_WEBHOOK_BYTES = 1024 * 1024;

class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function createPaymentHandlers({
  repository,
  provider,
  pricingResolver = async () => { throw new HttpError(503, "customer_pricing_unresolved"); },
  initializePreflight = null,
  capturePreflight = null,
  webhookSecret,
  apiSecret,
  callbackUrl,
  storefrontReturnUrl,
  resolutionOperationsEnabled = false,
  reconciliationOperationsEnabled = false,
  reconciliationToken,
  now = () => Date.now(),
} = {}) {
  if (!repository) throw new TypeError("A payment repository is required");

  return Object.freeze({
    initialize: (req, res) => initialize(req, res),
    callback: (req, res) => callback(req, res),
    webhook: (req, res) => webhook(req, res),
    capture: (req, res) => capture(req, res),
    release: (req, res) => release(req, res),
    reconcile: (req, res) => reconcile(req, res),
    status: (req, res) => status(req, res),
  });

  async function initialize(req, res) {
    setSecurityHeaders(res);
    if (!method(req, res, "POST")) return;
    if (!sameOrigin(req)) return send(res, 403, { error: "origin_rejected" });
    if (!isJson(req)) return send(res, 415, { error: "json_required" });
    if (!provider || typeof provider.initializePreauthorization !== "function") {
      return send(res, 503, { error: "payment_provider_unavailable" });
    }
    if (typeof callbackUrl !== "string" && typeof callbackUrl !== "function") {
      return send(res, 503, { error: "preview_callback_url_unavailable" });
    }
    const user = await authenticate(req, repository);
    if (!user) return send(res, 401, { error: "authentication_required" });
    let body;
    try { body = parseObject(req.body); } catch { return send(res, 400, { error: "invalid_request" }); }
    if (!exactKeys(body, ["orderId"])) return send(res, 400, { error: "invalid_request" });
    let orderId;
    try { orderId = requireUuid(body.orderId, "order id"); } catch { return send(res, 400, { error: "invalid_order" }); }

    try {
      const order = await repository.getCustomerOrder(orderId, user.id);
      if (!order || order.payment_method !== "card") return send(res, 404, { error: "card_order_not_found" });
      if (order.status !== "new" || !["unpaid", "pending", "failed"].includes(order.payment_status)) {
        return send(res, 409, { error: "order_not_eligible" });
      }
      // Optional server-only pilot gate. Runs before any ledger write or Paystack call.
      // No gate is installed for the existing DEMO S Test Mode runtime.
      if (initializePreflight !== null) {
        if (typeof initializePreflight !== "function") throw new HttpError(503, "pilot_gate_unavailable");
        try { await initializePreflight({ order, customerUserId: user.id }); }
        catch { throw new HttpError(403, "pilot_order_not_allowed"); }
      }
      const resolvedCallbackUrl = typeof callbackUrl === "function" ? callbackUrl(order) : callbackUrl;
      if (!isHttpsUrl(resolvedCallbackUrl)) return send(res, 503, { error: "preview_callback_url_unavailable" });
      const existingAttempt = await repository.getCardAttemptByOrderId(orderId);
      if (existingAttempt && [
        "awaiting_authorization", "authorized", "funds_reserved", "exchange_confirmed",
        "capture_requested", "capture_ongoing", "payment_captured", "capture_failed",
        "disputed", "refund_pending",
      ].includes(existingAttempt.paymentState)) {
        return send(res, 409, { error: "payment_attempt_already_exists" });
      }

      const pricing = await pricingResolver({ order, user });
      validatePricing(pricing);
      const subtotalCents = toCents(order.subtotal);
      const reference = exchange.generatePaymentReference();
      const created = await repository.createCardPaymentAttempt({
        orderId,
        reference,
        customerPriceAdjustmentCents: pricing.customerPriceAdjustmentCents,
        pricingPolicyReference: pricing.approvalReference,
      });
      if (!created || created.reference !== reference || created.orderSubtotalCents !== subtotalCents
          || created.amountCents !== subtotalCents + pricing.customerPriceAdjustmentCents) {
        throw new HttpError(502, "server_price_validation_failed");
      }

      const allocation = exchange.quoteOrderAllocation({
        businessId: order.business_id,
        subtotalCents: created.orderSubtotalCents,
        reservedOutstandingFeeCents: created.recoveredFeeCents,
        subaccountCode: created.subaccountCode,
        subaccountVerified: true,
      });
      if (allocation.currentCommissionCents !== created.currentCommissionCents
          || allocation.businessSettlementCents !== created.businessShareCents
          || allocation.platformAllocationCents + pricing.customerPriceAdjustmentCents !== created.platformShareCents) {
        throw new HttpError(502, "server_allocation_validation_failed");
      }
      const request = exchange.buildPreauthorizationRequest({
        customerEmail: user.email,
        orderId,
        allocation,
        pricingConfiguration: {
          status: "confirmed",
          approvalReference: pricing.approvalReference,
          customerPaymentAmountCents: created.amountCents,
          providerFeeBearer: pricing.providerFeeBearer,
        },
        reference,
        callbackUrl: resolvedCallbackUrl,
      });
      const result = await provider.initializePreauthorization(request);
      const authorizationUrl = result?.data?.authorization_url;
      if (!isPaystackCheckoutUrl(authorizationUrl) || result?.data?.reference !== reference) {
        throw new HttpError(502, "provider_initialization_unverified");
      }
      return send(res, 201, {
        orderId,
        reference,
        paymentState: "awaiting_authorization",
        authorizationUrl,
      });
    } catch (error) {
      return handleError(res, error, "payment_initialization_failed");
    }
  }

  async function callback(req, res) {
    setSecurityHeaders(res);
    if (!method(req, res, "GET")) return;
    if (!provider || typeof provider.verifyPreauthorization !== "function") {
      return send(res, 503, { error: "payment_provider_unavailable" });
    }
    const reference = singleQuery(req.query?.reference ?? req.query?.trxref);
    if (!validReference(reference)) return send(res, 400, { error: "invalid_payment_reference" });

    try {
      const attempt = await repository.getCardAttemptByReference(reference);
      if (!attempt) return send(res, 404, { error: "payment_not_found" });
      const verified = await provider.verifyPreauthorization({ reference });
      const data = verified?.data;
      if (!verified?.status || data?.reference !== reference
          || Number(data?.amount) !== attempt.amountCents || data?.currency !== "ZAR") {
        return send(res, 409, { error: "authorization_not_verified" });
      }
      if (!["reserved", "authorized", "success"].includes(data.status)) {
        return callbackResponse(req, res, {
          orderId: attempt.orderId,
          paymentState: safeProviderState(data.status),
        }, storefrontReturnUrl);
      }
      return callbackResponse(req, res, {
        orderId: attempt.orderId,
        reference,
        paymentState: "authorization_verified_waiting_for_webhook",
      }, storefrontReturnUrl);
    } catch (error) {
      return handleError(res, error, "payment_verification_unavailable");
    }
  }

  async function webhook(req, res) {
    setSecurityHeaders(res);
    if (!method(req, res, "POST")) return;
    let rawBody;
    try { rawBody = await readRawBody(req); } catch (error) {
      return send(res, error.status ?? 400, { error: error.code ?? "invalid_webhook_body" });
    }
    const signature = header(req, "paystack-signature");
    const legacySignature = header(req, "x-paystack-signature");
    const verification = exchange.verifyPaystackWebhookSignature({
      rawBody,
      paystackSignature: signature,
      legacySignature,
      webhookSecret,
      apiSecret,
      nowSeconds: Math.floor(now() / 1000),
    });
    if (!verification.valid) return send(res, 401, { error: "invalid_webhook_signature" });

    let event;
    try { event = exchange.parseVerifiedWebhook(rawBody); } catch {
      return send(res, 400, { error: "invalid_webhook_payload" });
    }
    try {
      const result = await processWebhook(event, rawBody);
      return send(res, 200, result);
    } catch (error) {
      return handleError(res, error, "webhook_processing_failed");
    }
  }

  async function processWebhook(event, rawBody) {
    const data = event.data;
    const reference = data.reference;
    if (!validReference(reference)) throw new HttpError(422, "webhook_reference_invalid");
    const attempt = await repository.getCardAttemptByReference(reference);
    if (!attempt) return { received: true, processed: false, reason: "unknown_reference" };
    const eventId = String(data.id ?? data.transaction_id ?? "");
    if (!eventId || eventId.length > 200) throw new HttpError(422, "webhook_event_id_invalid");
    const evidenceSha256 = sha256(rawBody);

    switch (event.event) {
      case "preauthorization.reserve.success": {
        if (attempt.paymentState !== "awaiting_authorization") {
          return { received: true, processed: false, duplicateOrStale: true };
        }
        verifyEventAmounts(data, attempt, attempt.amountCents);
        requireProviderStatus(data.status, ["reserved", "authorized", "success"]);
        const expiresAt = data.expiry_date ?? data.expires_at;
        if (!expiresAt || !Number.isFinite(Date.parse(expiresAt))) throw new HttpError(422, "webhook_expiry_invalid");
        await repository.recordCardFundsReserved({
          reference,
          eventId: `reserve:${eventId}`,
          amountCents: attempt.amountCents,
          currency: "ZAR",
          expiresAt,
          evidenceSha256,
        });
        return { received: true, processed: true, paymentState: "funds_reserved" };
      }
      case "preauthorization.reserve.failed": {
        if (attempt.paymentState !== "awaiting_authorization" && attempt.paymentState !== "authorized") {
          return { received: true, processed: false, duplicateOrStale: true };
        }
        verifyEventAmounts(data, attempt, attempt.amountCents);
        requireProviderStatus(data.status, ["failed", "reserve_failed"]);
        await repository.recordCardResolution({
          paymentAttemptId: attempt.paymentAttemptId,
          eventId: `reserve-failed:${eventId}`,
          reference,
          resolution: "payment_failed",
          amountCents: attempt.amountCents,
          currency: "ZAR",
          evidenceSha256,
        });
        return { received: true, processed: true, paymentState: "payment_failed" };
      }
      case "preauthorization.capture.success":
      case "preauthorization.capture.failed": {
        if (!attempt.captureAttemptId) return { received: true, processed: false, reason: "capture_not_claimed" };
        const captured = event.event.endsWith("success");
        verifyEventAmounts(data, attempt, captured ? attempt.amountCents : attempt.amountCents);
        requireProviderStatus(data.status, captured ? ["captured", "success"] : ["failed", "capture_failed"]);
        const providerStatus = captured ? "captured" : "failed";
        const transactionId = data.transaction_id ?? data.id;
        await repository.recordCardCaptureResult({
          captureAttemptId: attempt.captureAttemptId,
          eventId: `webhook:${eventId}`,
          transactionId: transactionId == null ? null : String(transactionId),
          reference,
          amountCents: Number(data.captured_amount ?? data.amount),
          currency: data.currency,
          providerStatus,
          evidenceSha256,
        });
        return { received: true, processed: true, paymentState: captured ? "payment_captured" : "capture_failed" };
      }
      case "preauthorization.release.success": {
        verifyEventAmounts(data, attempt, attempt.amountCents);
        requireProviderStatus(data.status, ["released", "success"]);
        await repository.recordCardAuthorizationRelease({
          paymentAttemptId: attempt.paymentAttemptId,
          eventId: `release:${eventId}`,
          reference,
          amountCents: attempt.amountCents,
          currency: data.currency,
          evidenceSha256,
        });
        return { received: true, processed: true, paymentState: "authorization_released" };
      }
      case "preauthorization.release.failed": {
        verifyEventAmounts(data, attempt, attempt.amountCents);
        requireProviderStatus(data.status, ["failed", "release_failed"]);
        if (typeof repository.recordCardReleaseFailure !== "function") {
          throw new HttpError(503, "release_failure_audit_not_ready");
        }
        await repository.recordCardReleaseFailure({
          paymentAttemptId: attempt.paymentAttemptId,
          eventId: `release-failed:${eventId}`,
          reference,
          amountCents: attempt.amountCents,
          currency: data.currency,
          evidenceSha256,
        });
        return { received: true, processed: true, paymentState: attempt.paymentState, financialResolutionRequired: true };
      }
      default:
        return { received: true, processed: false, reason: "event_not_applicable" };
    }
  }

  async function capture(req, res) {
    setSecurityHeaders(res);
    if (!method(req, res, "POST")) return;
    if (!sameOrigin(req)) return send(res, 403, { error: "origin_rejected" });
    if (!isJson(req)) return send(res, 415, { error: "json_required" });
    if (!provider || typeof provider.capturePreauthorization !== "function") {
      return send(res, 503, { error: "payment_provider_unavailable" });
    }
    const user = await authenticate(req, repository);
    if (!user) return send(res, 401, { error: "authentication_required" });
    let body;
    try { body = parseObject(req.body); } catch { return send(res, 400, { error: "invalid_request" }); }
    if (!exactKeys(body, ["orderId"])) return send(res, 400, { error: "invalid_request" });
    let orderId;
    try { orderId = requireUuid(body.orderId, "order id"); } catch { return send(res, 400, { error: "invalid_order" }); }

    try {
      const order = await repository.getBusinessOrder(orderId, user.id);
      if (!order || order.payment_method !== "card") return send(res, 404, { error: "card_order_not_found" });
      // Optional owner-side pilot restriction. Runs before the atomic capture claim.
      if (capturePreflight !== null) {
        if (typeof capturePreflight !== "function") throw new HttpError(503, "pilot_capture_gate_unavailable");
        try { await capturePreflight({ order, businessOwnerUserId: user.id }); }
        catch { throw new HttpError(403, "pilot_capture_not_allowed"); }
      }
      const result = await exchange.requestCaptureAfterVerifiedCollection({
        orderId,
        repository,
        provider,
        now: now(),
      });
      return send(res, result.requested ? 202 : 409, {
        orderId,
        requested: result.requested,
        decision: result.decision ?? null,
        providerStatus: result.providerStatus ?? null,
        settlementStatus: result.settlementStatus ?? null,
      });
    } catch (error) {
      return handleError(res, error, "capture_request_failed");
    }
  }

  async function release(req, res) {
    setSecurityHeaders(res);
    if (!method(req, res, "POST")) return;
    if (!sameOrigin(req)) return send(res, 403, { error: "origin_rejected" });
    if (!resolutionOperationsEnabled) {
      return send(res, 503, { error: "resolution_operations_disabled" });
    }
    if (!provider || typeof provider.releasePreauthorization !== "function") {
      return send(res, 503, { error: "payment_provider_unavailable" });
    }
    if (!isJson(req)) return send(res, 415, { error: "json_required" });
    const user = await authenticate(req, repository);
    if (!user) return send(res, 401, { error: "authentication_required" });
    let body;
    try { body = parseObject(req.body); } catch { return send(res, 400, { error: "invalid_request" }); }
    if (!exactKeys(body, ["orderId"])) return send(res, 400, { error: "invalid_request" });
    let orderId;
    try { orderId = requireUuid(body.orderId, "order id"); } catch { return send(res, 400, { error: "invalid_order" }); }
    try {
      const order = await repository.getBusinessOrder(orderId, user.id);
      if (!order || order.payment_method !== "card") return send(res, 404, { error: "card_order_not_found" });
      if (order.status !== "cancelled") return send(res, 409, { error: "order_not_cancelled" });
      const attempt = await repository.getCardAttemptByOrderId(orderId);
      if (!attempt || attempt.paymentState !== "funds_reserved" || attempt.captureAttemptId) {
        return send(res, 409, { error: "authorization_not_releasable" });
      }
      const providerResponse = await provider.releasePreauthorization({ reference: attempt.reference });
      const data = providerResponse?.data;
      if (providerResponse?.status !== true || data?.reference !== attempt.reference
          || !["released", "success"].includes(data?.status)) {
        return send(res, 202, { orderId, releaseStatus: "verification_pending" });
      }
      await repository.recordCardAuthorizationRelease({
        paymentAttemptId: attempt.paymentAttemptId,
        eventId: `api-release:${data.id ?? attempt.reference}`,
        reference: attempt.reference,
        amountCents: attempt.amountCents,
        currency: "ZAR",
        evidenceSha256: sha256(JSON.stringify(providerResponse)),
      });
      return send(res, 200, { orderId, paymentState: "authorization_released" });
    } catch (error) {
      return handleError(res, error, "authorization_release_failed");
    }
  }

  async function status(req, res) {
    setSecurityHeaders(res);
    if (!method(req, res, "GET")) return;
    const user = await authenticate(req, repository);
    if (!user) return send(res, 401, { error: "authentication_required" });
    const orderId = singleQuery(req.query?.orderId ?? req.query?.order_id);
    try { requireUuid(orderId, "order id"); } catch { return send(res, 400, { error: "invalid_order" }); }
    try {
      const order = await repository.getOrderForActor(orderId, user.id);
      if (!order) return send(res, 404, { error: "order_not_found" });
      if (order.payment_method !== "card") {
        return send(res, 200, { orderId, paymentMethod: order.payment_method, paymentState: "not_applicable" });
      }
      const attempt = await repository.getCardAttemptByOrderId(orderId);
      return send(res, 200, {
        orderId,
        paymentMethod: "card",
        orderStatus: order.status,
        paymentState: attempt?.paymentState ?? "not_started",
        settlementState: attempt?.settlementState ?? "not_started",
      });
    } catch (error) {
      return handleError(res, error, "payment_status_unavailable");
    }
  }

  async function reconcile(req, res) {
    setSecurityHeaders(res);
    if (!method(req, res, "POST")) return;
    if (!reconciliationOperationsEnabled || typeof reconciliationToken !== "string"
        || reconciliationToken.length < 32) {
      return send(res, 503, { error: "settlement_reconciliation_disabled" });
    }
    if (!constantTimeSecretMatch(header(req, "authorization"), `Bearer ${reconciliationToken}`)) {
      return send(res, 401, { error: "reconciliation_authentication_required" });
    }
    if (!isJson(req)) return send(res, 415, { error: "json_required" });
    let body;
    try { body = parseObject(req.body); } catch { return send(res, 400, { error: "invalid_request" }); }
    if (!exactKeys(body, ["orderId"])) return send(res, 400, { error: "invalid_request" });
    let orderId;
    try { orderId = requireUuid(body.orderId, "order id"); } catch { return send(res, 400, { error: "invalid_order" }); }
    try {
      const attempt = await repository.getCardAttemptByOrderId(orderId);
      if (!attempt) return send(res, 404, { error: "payment_not_found" });
      const result = await reconcileCapturedSettlement({ attempt, provider, repository, now: now() });
      return send(res, 200, {
        orderId,
        settlementState: result.settlementState,
        duplicate: result.duplicate,
      });
    } catch (error) {
      if (error instanceof SettlementEvidenceError) {
        if (error.status === 202) return send(res, 202, { settlementState: "pending" });
        return send(res, error.status, { error: error.code });
      }
      return handleError(res, error, "settlement_reconciliation_failed");
    }
  }
}

function validatePricing(pricing) {
  if (!pricing || pricing.status !== "confirmed"
      || typeof pricing.approvalReference !== "string" || !pricing.approvalReference.trim()
      || pricing.providerFeeBearer !== "account"
      || pricing.customerPriceAdjustmentCents !== 0) {
    throw new HttpError(503, "customer_pricing_unresolved");
  }
}

function verifyEventAmounts(data, attempt, expectedAmount) {
  const amount = Number(data.captured_amount ?? data.amount);
  if (data.reference !== attempt.reference || data.currency !== "ZAR" || amount !== expectedAmount) {
    throw new HttpError(422, "webhook_payment_mismatch");
  }
}

function toCents(amount) {
  const numeric = typeof amount === "number" ? amount : Number(amount);
  if (!Number.isFinite(numeric) || numeric < 1 || Math.round(numeric * 100) !== numeric * 100) {
    throw new HttpError(422, "invalid_server_order_total");
  }
  const cents = Math.round(numeric * 100);
  if (!Number.isSafeInteger(cents)) throw new HttpError(422, "invalid_server_order_total");
  return cents;
}

function isPaystackCheckoutUrl(value) {
  try { const url = new URL(value); return url.protocol === "https:" && url.hostname === "checkout.paystack.com"; }
  catch { return false; }
}

function isHttpsUrl(value) {
  try { return new URL(value).protocol === "https:"; } catch { return false; }
}

function requireProviderStatus(status, allowed) {
  if (status !== undefined && !allowed.includes(status)) throw new HttpError(422, "webhook_provider_status_mismatch");
}

function safeProviderState(status) {
  return ["reserved", "authorized", "success", "ongoing", "captured", "released", "failed", "abandoned"].includes(status)
    ? status : "verification_pending";
}

async function authenticate(req, repository) {
  const value = header(req, "authorization");
  const match = /^Bearer ([A-Za-z0-9._~-]{20,8192})$/.exec(value ?? "");
  if (!match) return null;
  return repository.authenticateUser(match[1]);
}

function setSecurityHeaders(res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
}

function method(req, res, expected) {
  if (req.method === expected) return true;
  res.setHeader("Allow", expected);
  send(res, 405, { error: "method_not_allowed" });
  return false;
}

function sameOrigin(req) {
  const origin = header(req, "origin");
  const host = header(req, "x-forwarded-host")?.split(",")[0].trim() || header(req, "host");
  const forwardedProto = header(req, "x-forwarded-proto")?.split(",")[0].trim();
  if (!origin || !host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === "https:" && parsed.host.toLowerCase() === host.toLowerCase()
      && (!forwardedProto || forwardedProto === "https");
  } catch { return false; }
}

function isJson(req) {
  return /^application\/json(?:\s*;|$)/i.test(header(req, "content-type") ?? "");
}

function parseObject(value) {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("Invalid JSON object");
  return parsed;
}

function exactKeys(object, keys) {
  return Object.keys(object).length === keys.length && keys.every(key => Object.hasOwn(object, key));
}

function singleQuery(value) {
  return Array.isArray(value) ? null : typeof value === "string" ? value : null;
}

function validReference(value) {
  return typeof value === "string" && /^[A-Za-z0-9.=-]{8,100}$/.test(value);
}

function header(req, name) {
  const headers = req.headers ?? {};
  return headers[name.toLowerCase()] ?? headers[name] ?? null;
}

function constantTimeSecretMatch(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

async function readRawBody(req) {
  if (Buffer.isBuffer(req.rawBody)) {
    if (req.rawBody.length > MAX_WEBHOOK_BYTES) throw new HttpError(413, "webhook_body_too_large");
    return req.rawBody;
  }
  if (Buffer.isBuffer(req.body)) {
    if (req.body.length > MAX_WEBHOOK_BYTES) throw new HttpError(413, "webhook_body_too_large");
    return req.body;
  }
  if (typeof req.body === "string") {
    const body = Buffer.from(req.body, "utf8");
    if (body.length > MAX_WEBHOOK_BYTES) throw new HttpError(413, "webhook_body_too_large");
    return body;
  }
  if (!req || typeof req[Symbol.asyncIterator] !== "function") throw new HttpError(400, "webhook_body_required");
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > MAX_WEBHOOK_BYTES) throw new HttpError(413, "webhook_body_too_large");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, length);
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function send(res, statusCode, payload) {
  return res.status(statusCode).json(payload);
}

function callbackResponse(req, res, payload, storefrontReturnUrl) {
  const slug = singleQuery(req.query?.returnSlug);
  const returnUrl = typeof storefrontReturnUrl === "function" ? storefrontReturnUrl(slug) : undefined;
  const accept = String(header(req, "accept") || "");
  if (returnUrl && /text\/html/i.test(accept)) {
    setSecurityHeaders(res);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Location", returnUrl);
    return res.status(303).end();
  }
  return send(res, 200, payload);
}

function handleError(res, error, fallback) {
  const statusCode = error instanceof HttpError || error instanceof PaymentRepositoryError
    ? error.status : 503;
  const code = error instanceof HttpError ? error.code
    : error instanceof PaymentRepositoryError ? "payment_database_unavailable" : fallback;
  if (statusCode >= 500) console.warn("StoreNest payment operation unavailable", { operation: fallback, statusCode });
  return send(res, statusCode, { error: code });
}

module.exports = { createPaymentHandlers, HttpError, MAX_WEBHOOK_BYTES };
