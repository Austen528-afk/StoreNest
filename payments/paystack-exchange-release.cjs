"use strict";

const crypto = require("node:crypto");
const { parsePaystackJson } = require("./paystack-provider-json.cjs");

const CURRENCY = "ZAR";
const STORE_NEST_FEE_BPS = 500;
const PREAUTH_RESERVATION_FEE_CENTS = 100;
const LOCAL_CARD_FEE_BPS = 290;
const INTERNATIONAL_CARD_FEE_BPS = 310;
const CARD_FIXED_FEE_CENTS = 100;
const PROVIDER_VAT_BPS = 1500;
const MAX_PREAUTH_DAYS = 7;

const PAYMENT_STATES = Object.freeze([
  "created",
  "awaiting_authorization",
  "authorized",
  "funds_reserved",
  "exchange_confirmed",
  "capture_requested",
  "capture_ongoing",
  "payment_captured",
  "authorization_released",
  "capture_failed",
  "payment_failed",
  "abandoned",
  "expired",
  "cancelled",
  "refund_pending",
  "refunded",
  "disputed",
  "chargeback",
]);

const ALLOWED_TRANSITIONS = Object.freeze({
  created: ["awaiting_authorization", "cancelled"],
  awaiting_authorization: ["authorized", "payment_failed", "abandoned", "cancelled", "expired"],
  authorized: ["funds_reserved", "payment_failed", "expired", "cancelled", "disputed"],
  funds_reserved: ["exchange_confirmed", "authorization_released", "payment_failed", "abandoned", "expired", "disputed"],
  exchange_confirmed: ["capture_requested", "disputed"],
  capture_requested: ["capture_ongoing", "payment_captured", "capture_failed", "payment_failed", "disputed"],
  capture_ongoing: ["payment_captured", "capture_failed", "payment_failed", "disputed"],
  payment_captured: ["refund_pending", "refunded", "disputed", "chargeback"],
  capture_failed: ["authorization_released", "payment_failed", "disputed"],
  payment_failed: ["authorization_released", "disputed"],
  abandoned: ["authorization_released", "disputed"],
  refund_pending: ["refunded", "disputed", "chargeback"],
  disputed: ["refund_pending", "refunded", "chargeback"],
  chargeback: ["refunded"],
  authorization_released: [],
  expired: ["authorization_released", "disputed"],
  cancelled: ["authorization_released"],
  refunded: [],
});

const EVENT_TO_STATE = Object.freeze({
  "preauthorization.reserve.success": "funds_reserved",
  "preauthorization.capture.success": "payment_captured",
  "preauthorization.capture.failed": "capture_failed",
  "preauthorization.release.success": "authorization_released",
});

function requireInteger(value, label, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new TypeError(`Invalid ${label}`);
  }
  return value;
}

function roundHalfUp(numerator, denominator) {
  return Math.floor((numerator + Math.floor(denominator / 2)) / denominator);
}

function quoteOrderAllocation({
  businessId,
  subtotalCents,
  reservedOutstandingFeeCents = 0,
  subaccountCode,
  subaccountVerified,
}) {
  if (typeof businessId !== "string" || !businessId.trim()) throw new TypeError("Invalid business");
  requireInteger(subtotalCents, "subtotal", { min: 100, max: 100000000 });
  requireInteger(reservedOutstandingFeeCents, "reserved outstanding fee");
  if (typeof subaccountCode !== "string" || !/^ACCT_[A-Za-z0-9]+$/.test(subaccountCode)) {
    throw new TypeError("Invalid Paystack subaccount");
  }
  if (subaccountVerified !== true) throw new Error("Business bank subaccount is not verified");

  const currentCommissionCents = roundHalfUp(subtotalCents * STORE_NEST_FEE_BPS, 10000);
  const afterCurrentFeeCents = subtotalCents - currentCommissionCents;
  const recoveredOutstandingFeeCents = Math.min(reservedOutstandingFeeCents, afterCurrentFeeCents);
  const businessSettlementCents = afterCurrentFeeCents - recoveredOutstandingFeeCents;
  const platformAllocationCents = currentCommissionCents + recoveredOutstandingFeeCents;

  if (businessSettlementCents + platformAllocationCents !== subtotalCents) {
    throw new Error("Order allocation does not balance");
  }

  return Object.freeze({
    businessId,
    currency: CURRENCY,
    subtotalCents,
    // Provider-cost recovery and lawful customer pricing have not been approved.
    customerPaymentAmountCents: null,
    customerPricingStatus: "unresolved",
    currentCommissionCents,
    reservedOutstandingFeeCents,
    recoveredOutstandingFeeCents,
    remainingOutstandingFeeCents: reservedOutstandingFeeCents - recoveredOutstandingFeeCents,
    businessSettlementCents,
    platformAllocationCents,
    subaccountCode,
  });
}

function estimatePreauthorizationCost({ amountCents, cardType = "local" }) {
  requireInteger(amountCents, "capture amount", { min: 100, max: 100000000 });
  const transactionFeeBps = cardType === "local"
    ? LOCAL_CARD_FEE_BPS
    : cardType === "international"
      ? INTERNATIONAL_CARD_FEE_BPS
      : null;
  if (transactionFeeBps === null) throw new TypeError("Unsupported card type");

  const reservationFeeCents = PREAUTH_RESERVATION_FEE_CENTS;
  const transactionFeeCents = roundHalfUp(amountCents * transactionFeeBps, 10000) + CARD_FIXED_FEE_CENTS;
  const providerFeesExcludingVatCents = reservationFeeCents + transactionFeeCents;
  const providerVatCents = roundHalfUp(providerFeesExcludingVatCents * PROVIDER_VAT_BPS, 10000);

  return Object.freeze({
    model: "published-standard-pricing-estimate",
    currency: CURRENCY,
    cardType,
    amountCents,
    reservationFeeCents,
    transactionFeeCents,
    providerFeesExcludingVatCents,
    providerVatCents,
    estimatedProviderCostCents: providerFeesExcludingVatCents + providerVatCents,
    customerSurchargeCents: 0,
  });
}

function generatePaymentReference(randomBytes = crypto.randomBytes) {
  // Keep all 128 random bits in 22 characters using the allowed reference alphabet.
  return `sn-pre-${randomBytes(16).toString("base64url").replaceAll("_", ".")}`;
}

function buildPreauthorizationRequest({
  customerEmail,
  orderId,
  allocation,
  pricingConfiguration,
  reference = generatePaymentReference(),
  callbackUrl,
}) {
  if (typeof customerEmail !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
    throw new TypeError("Invalid customer email");
  }
  if (typeof orderId !== "string" || !orderId.trim()) throw new TypeError("Invalid order id");
  if (!allocation || allocation.currency !== CURRENCY) throw new TypeError("Invalid server order allocation");
  if (allocation.subaccountCode == null || allocation.businessSettlementCents == null) {
    throw new TypeError("Missing server-verified business settlement mapping");
  }
  requireInteger(allocation.subtotalCents, "order amount", { min: 100 });
  requireInteger(allocation.businessSettlementCents, "business split share");
  if (allocation.businessSettlementCents + allocation.platformAllocationCents !== allocation.subtotalCents) {
    throw new Error("Split shares do not match the validated order amount");
  }
  if (!pricingConfiguration || pricingConfiguration.status !== "confirmed"
      || typeof pricingConfiguration.approvalReference !== "string"
      || !pricingConfiguration.approvalReference.trim()) {
    throw new Error("Paystack fees and customer pricing remain unresolved; payment initialization is blocked");
  }
  const providerFeeBearer = pricingConfiguration.providerFeeBearer;
  if (!["account", "subaccount"].includes(providerFeeBearer)) {
    throw new TypeError("Paystack preauthorization fee bearer requires an explicit confirmed configuration");
  }
  const customerPaymentAmountCents = requireInteger(
    pricingConfiguration.customerPaymentAmountCents,
    "confirmed customer payment amount",
    { min: allocation.subtotalCents, max: 100000000 },
  );
  const customerPriceAdjustmentCents = customerPaymentAmountCents - allocation.subtotalCents;
  if (customerPriceAdjustmentCents !== 0) {
    throw new Error("Customer payment must equal the validated order subtotal");
  }
  if (providerFeeBearer !== "account") {
    throw new Error("The confirmed pricing model must route provider costs to StoreNest’s main account");
  }
  const expectedPlatformGrossShareCents = allocation.platformAllocationCents + customerPriceAdjustmentCents;
  if (typeof reference !== "string" || !/^[A-Za-z0-9.=-]{8,100}$/.test(reference)) {
    throw new TypeError("Invalid Paystack reference");
  }
  if (callbackUrl !== undefined) {
    let parsed;
    try { parsed = new URL(callbackUrl); } catch { throw new TypeError("Invalid callback URL"); }
    if (parsed.protocol !== "https:") throw new TypeError("Callback URL must use HTTPS");
  }

  return Object.freeze({
    email: customerEmail,
    amount: customerPaymentAmountCents,
    currency: CURRENCY,
    reference,
    expire_action: "release",
    expire_after_days: 5,
    split: {
      name: `StoreNest order ${orderId}`.slice(0, 100),
      type: "flat",
      currency: CURRENCY,
      bearer_type: providerFeeBearer,
      ...(providerFeeBearer === "subaccount" ? { bearer_subaccount: allocation.subaccountCode } : {}),
      subaccounts: [{
        subaccount: allocation.subaccountCode,
        share: allocation.businessSettlementCents,
      }],
    },
    bearer: providerFeeBearer,
    metadata: {
      order_id: orderId,
      business_id: allocation.businessId,
      purpose: "exchange_confirmed_order",
      goods_subtotal_cents: allocation.subtotalCents,
      approved_customer_price_adjustment_cents: customerPriceAdjustmentCents,
      pricing_approval_reference: pricingConfiguration.approvalReference,
      storenest_commission_and_recovery_cents: allocation.platformAllocationCents,
      expected_platform_gross_share_cents: expectedPlatformGrossShareCents,
    },
    ...(callbackUrl ? { callback_url: callbackUrl } : {}),
  });
}

function assertCaptureEligible(snapshot, now = Date.now()) {
  if (!snapshot || typeof snapshot !== "object") throw new TypeError("Missing trusted order snapshot");
  if (snapshot.paymentMethod !== "card") throw new Error("Only a card order can be captured by this flow");
  if (snapshot.orderStatus !== "completed") throw new Error("Order collection has not been completed");
  if (!snapshot.collectionPinConsumedAt) throw new Error("Collection PIN verification is not recorded");
  if (snapshot.paymentState !== "funds_reserved") throw new Error("Payment funds are not reserved");
  if (snapshot.captureAttemptExists !== false) throw new Error("A capture has already been requested");
  const expiry = Date.parse(snapshot.authorizationExpiresAt);
  if (!Number.isFinite(expiry) || expiry <= now) throw new Error("Card authorization has expired");
  requireInteger(snapshot.reservedAmountCents, "reserved amount", { min: 100 });
  requireInteger(snapshot.captureAmountCents, "capture amount", { min: 100 });
  requireInteger(snapshot.customerPaymentAmountCents, "customer payment amount", { min: 100 });
  requireInteger(snapshot.customerPriceAdjustmentCents, "customer price adjustment", { min: 0 });
  if (snapshot.validatedOrderSubtotalCents + snapshot.customerPriceAdjustmentCents !== snapshot.customerPaymentAmountCents) {
    throw new Error("Customer payment does not match the validated order and approved adjustment");
  }
  if (snapshot.captureAmountCents > snapshot.reservedAmountCents) {
    throw new Error("Capture amount exceeds the reserved amount");
  }
  if (snapshot.captureAmountCents !== snapshot.customerPaymentAmountCents) {
    throw new Error("Capture amount does not match the authorized customer payment");
  }
  if (typeof snapshot.reference !== "string" || !snapshot.reference) throw new Error("Missing provider reference");
  return true;
}

// repository.claimCaptureForCompletedCollection must be an atomic, server-only DB operation.
// The database function checks the completed order, consumed PIN, active reservation,
// expiry, server-calculated amount, and unique capture row while holding the relevant locks.
// Do not require a second, potentially stale browser or REST snapshot after that claim.
async function requestCaptureAfterVerifiedCollection({ orderId, repository, provider, now = Date.now() }) {
  if (typeof orderId !== "string" || !orderId) throw new TypeError("Invalid order id");
  if (!repository || typeof repository.claimCaptureForCompletedCollection !== "function") {
    throw new TypeError("A server-side atomic capture repository is required");
  }
  if (!provider || typeof provider.capturePreauthorization !== "function") {
    throw new TypeError("A Paystack provider client is required");
  }
  if (typeof repository.recordCaptureProviderResponse !== "function"
      || typeof repository.recordCaptureTransportUncertainty !== "function") {
    throw new TypeError("Capture result and uncertainty persistence are required");
  }

  const claim = await repository.claimCaptureForCompletedCollection(orderId);
  if (!claim || claim.decision !== "claimed") {
    return Object.freeze({ requested: false, decision: claim?.decision ?? "not_eligible" });
  }
  if (typeof claim.captureAttemptId !== "string" || !claim.captureAttemptId
      || typeof claim.paymentAttemptId !== "string" || !claim.paymentAttemptId
      || typeof claim.reference !== "string" || !/^[A-Za-z0-9.=-]{8,100}$/.test(claim.reference)) {
    throw new TypeError("The atomic database capture claim is incomplete");
  }
  requireInteger(claim.amountCents, "claimed capture amount", { min: 100, max: 100000000 });
  const expiry = Date.parse(claim.authorizationExpiresAt);
  if (!Number.isFinite(expiry) || expiry <= now) {
    throw new Error("The atomic database capture claim has an invalid or expired authorization");
  }

  let providerResponse;
  try {
    providerResponse = await provider.capturePreauthorization({
      reference: claim.reference,
      amountCents: claim.amountCents,
    });
  } catch (error) {
    if (typeof repository.recordCaptureTransportUncertainty === "function") {
      await repository.recordCaptureTransportUncertainty(claim.captureAttemptId);
    }
    // Do not retry a possibly-submitted capture automatically. Verify the provider state first.
    throw new Error("Capture outcome is uncertain; reconcile the provider reference before retrying", { cause: error });
  }

  await repository.recordCaptureProviderResponse(claim.captureAttemptId, providerResponse, claim);
  return Object.freeze({
    requested: true,
    captureAttemptId: claim.captureAttemptId,
    providerStatus: providerResponse?.data?.status ?? "unknown",
    settlementStatus: "pending_reconciliation",
  });
}

function transitionPaymentState(current, next) {
  if (!PAYMENT_STATES.includes(current) || !PAYMENT_STATES.includes(next)) {
    throw new TypeError("Unknown payment state");
  }
  if (!ALLOWED_TRANSITIONS[current].includes(next)) {
    throw new Error(`Payment state transition not allowed: ${current} -> ${next}`);
  }
  return next;
}

function rawBodyBuffer(rawBody) {
  if (Buffer.isBuffer(rawBody)) return rawBody;
  if (typeof rawBody === "string") return Buffer.from(rawBody, "utf8");
  if (rawBody instanceof Uint8Array) return Buffer.from(rawBody);
  throw new TypeError("Raw webhook body bytes are required");
}

function safeHexEqual(expectedBuffer, receivedHex) {
  if (typeof receivedHex !== "string" || !/^[0-9a-f]{128}$/i.test(receivedHex)) return false;
  const received = Buffer.from(receivedHex, "hex");
  return expectedBuffer.length === received.length && crypto.timingSafeEqual(expectedBuffer, received);
}

function verifyPaystackWebhookSignature({
  rawBody,
  paystackSignature,
  legacySignature,
  webhookSecret,
  apiSecret,
  nowSeconds = Math.floor(Date.now() / 1000),
  maxClockSkewSeconds = 300,
}) {
  const body = rawBodyBuffer(rawBody);
  if (webhookSecret && typeof paystackSignature === "string") {
    const fields = paystackSignature.split(",").map(part => part.trim());
    const timestampValue = fields.find(part => part.startsWith("t="))?.slice(2);
    const timestamp = /^\d+$/.test(timestampValue ?? "") ? Number(timestampValue) : NaN;
    const signatures = fields.filter(part => part.startsWith("v1=")).map(part => part.slice(3));
    if (Number.isSafeInteger(timestamp) && Math.abs(nowSeconds - timestamp) <= maxClockSkewSeconds) {
      const expected = crypto.createHmac("sha512", webhookSecret).update(`${timestamp}.`).update(body).digest();
      if (signatures.some(value => {
        const signature = value.slice(value.indexOf(":") + 1);
        return value.includes(":") && safeHexEqual(expected, signature);
      })) return Object.freeze({ valid: true, method: "paystack-signature", timestampBounded: true });
    }
  }

  if (apiSecret && typeof legacySignature === "string") {
    const expected = crypto.createHmac("sha512", apiSecret).update(body).digest();
    if (safeHexEqual(expected, legacySignature)) {
      return Object.freeze({ valid: true, method: "x-paystack-signature", timestampBounded: false });
    }
  }
  return Object.freeze({ valid: false, method: null, timestampBounded: false });
}

function parseVerifiedWebhook(rawBody) {
  const body = rawBodyBuffer(rawBody);
  try {
    const parsed = parsePaystackJson(body);
    if (!parsed || typeof parsed.event !== "string" || !parsed.data || typeof parsed.data !== "object") {
      throw new Error("Invalid payload");
    }
    return parsed;
  } catch {
    throw new TypeError("Invalid Paystack webhook payload");
  }
}

function webhookIdempotencyKey(event, rawBody) {
  if (!event || typeof event.event !== "string" || !event.data) throw new TypeError("Invalid webhook event");
  const data = event.data;
  const stable = [event.event, data.id ?? data.transaction_id ?? "", data.reference ?? "", data.status ?? "", data.amount ?? data.captured_amount ?? "", data.currency ?? ""].join("\u0000");
  const identity = data.id != null || data.transaction_id != null ? stable : `${stable}\u0000${crypto.createHash("sha256").update(rawBodyBuffer(rawBody)).digest("hex")}`;
  return crypto.createHash("sha256").update(identity).digest("hex");
}

function validatePreauthorizationEvent(event, { reference, reservedAmountCents, captureAmountCents = reservedAmountCents, currency = CURRENCY }) {
  if (!event || !EVENT_TO_STATE[event.event] || !event.data) throw new Error("Unsupported Paystack preauthorization event");
  const data = event.data;
  if (data.reference !== reference) throw new Error("Payment reference mismatch");
  if (data.currency !== currency) throw new Error("Payment currency mismatch");
  const providerAmount = event.event === "preauthorization.capture.success"
    ? (data.captured_amount ?? data.amount)
    : data.amount;
  const expectedAmount = event.event === "preauthorization.capture.success" ? captureAmountCents : reservedAmountCents;
  requireInteger(providerAmount, "provider amount", { min: 1 });
  if (providerAmount !== expectedAmount) throw new Error("Provider amount mismatch");
  const nextState = EVENT_TO_STATE[event.event];
  const permittedProviderStatuses = {
    "preauthorization.reserve.success": ["reserved", "authorized", "success"],
    "preauthorization.capture.success": ["captured", "success"],
    "preauthorization.capture.failed": ["failed", "capture_failed"],
    "preauthorization.release.success": ["released", "success"],
  }[event.event];
  if (data.status && !permittedProviderStatuses.includes(data.status)) {
    throw new Error("Provider status does not match event");
  }
  return Object.freeze({
    nextState,
    reference,
    providerAmountCents: providerAmount,
    currency,
    providerTransactionId: data.transaction_id ?? null,
    providerEventId: data.id ?? null,
    capturedAt: data.captured_at ?? null,
  });
}

// observations must be produced by a server-side mapper from Paystack's captured transaction
// and both account settlement records. Synthetic test fixtures do not verify the provider schema.
function reconcileSplitSettlement({ expected, observations }) {
  if (!expected || !observations) throw new TypeError("Expected allocation and provider observations are required");
  const { reference, currency = CURRENCY, capturedAmountCents, platformGrossShareCents, businessGrossShareCents, subaccountCode } = expected;
  requireInteger(capturedAmountCents, "captured amount", { min: 1 });
  requireInteger(platformGrossShareCents, "platform allocation");
  requireInteger(businessGrossShareCents, "business allocation");
  if (platformGrossShareCents + businessGrossShareCents !== capturedAmountCents) throw new Error("Expected split does not balance");

  const capture = observations.capture;
  const platform = observations.platformSettlement;
  const business = observations.businessSettlement;
  if (!capture || capture.status !== "captured" || capture.reference !== reference || capture.currency !== currency || capture.amountCents !== capturedAmountCents) {
    throw new Error("Captured transaction does not match the server order");
  }
  if (!platform || platform.status !== "success" || !platform.settlementId || platform.reference !== reference || platform.currency !== currency || platform.grossAllocationCents !== platformGrossShareCents) {
    throw new Error("StoreNest settlement is incomplete or mismatched");
  }
  if (!business || business.status !== "success" || !business.settlementId || business.reference !== reference || business.currency !== currency || business.subaccountCode !== subaccountCode || business.grossAllocationCents !== businessGrossShareCents) {
    throw new Error("Business settlement is incomplete or mismatched");
  }
  requireInteger(platform.providerFeesCents, "reconciled provider fees");
  requireInteger(platform.netSettlementCents, "StoreNest net settlement");
  requireInteger(business.netSettlementCents, "business net settlement");
  if (platform.netSettlementCents + platform.providerFeesCents !== platform.grossAllocationCents) {
    throw new Error("StoreNest settlement does not reconcile to the gross split and provider fees");
  }
  if (business.netSettlementCents !== business.grossAllocationCents) {
    throw new Error("Business settlement does not match its gross split");
  }
  return Object.freeze({
    reconciled: true,
    reference,
    captureSettlementId: capture.settlementId ?? null,
    platformSettlementId: platform.settlementId,
    businessSettlementId: business.settlementId,
    collectedPlatformFeeCents: (expected.currentCommissionCents ?? 0) + (expected.recoveredOutstandingFeeCents ?? 0),
    recoveredOutstandingFeeCents: expected.recoveredOutstandingFeeCents ?? 0,
    currentCommissionCents: expected.currentCommissionCents ?? 0,
    providerFeesCents: platform.providerFeesCents,
    platformNetSettlementCents: platform.netSettlementCents,
    businessNetSettlementCents: business.netSettlementCents,
  });
}

function publisherCommissionEligibility({ orderStatus, settlementReconciliation, feeCollectionCents, publisherId, commissionRateBps }) {
  requireInteger(feeCollectionCents, "eligible collected StoreNest fee");
  requireInteger(commissionRateBps, "publisher commission rate", { max: 10000 });
  if (!publisherId || orderStatus !== "completed" || settlementReconciliation?.reconciled !== true || feeCollectionCents === 0 || feeCollectionCents > settlementReconciliation.collectedPlatformFeeCents) {
    return Object.freeze({ eligible: false, commissionCents: 0 });
  }
  return Object.freeze({
    eligible: true,
    eligibleFeeCents: feeCollectionCents,
    commissionRateBps,
    commissionCents: roundHalfUp(feeCollectionCents * commissionRateBps, 10000),
  });
}

module.exports = {
  CURRENCY,
  PAYMENT_STATES,
  STORE_NEST_FEE_BPS,
  quoteOrderAllocation,
  estimatePreauthorizationCost,
  generatePaymentReference,
  buildPreauthorizationRequest,
  assertCaptureEligible,
  requestCaptureAfterVerifiedCollection,
  transitionPaymentState,
  verifyPaystackWebhookSignature,
  parseVerifiedWebhook,
  webhookIdempotencyKey,
  validatePreauthorizationEvent,
  reconcileSplitSettlement,
  publisherCommissionEligibility,
};
