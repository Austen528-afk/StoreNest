"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createPaymentHandlers } = require("../server/paystack/handlers.cjs");
const { reconcileCapturedSettlement } = require("../server/paystack/reconciliation.cjs");

const ORDER_ID = "00000000-0000-4000-8000-000000000401";
const PAYMENT_ID = "00000000-0000-4000-8000-000000000501";
const REFERENCE = "sn-pre-test-order-0001";
const TOKEN = "synthetic-reconciliation-token-longer-than-32-chars";
const NOW = Date.parse("2026-11-29T12:00:00.000Z");

function attempt(overrides = {}) {
  return {
    paymentAttemptId: PAYMENT_ID,
    orderId: ORDER_ID,
    reference: REFERENCE,
    paymentState: "payment_captured",
    settlementState: "pending",
    amountCents: 10564,
    platformShareCents: 1064,
    businessShareCents: 9500,
    subaccountCode: "ACCT_SYNTHETIC01",
    providerTransactionId: "900812",
    capturedAt: "2026-11-28T11:00:00.000Z",
    ...overrides,
  };
}

function makeProvider(overrides = {}) {
  const calls = [];
  return {
    calls,
    async verifyTransaction(input) {
      calls.push(["verify", input]);
      return overrides.verification ?? { status: true, data: {
        id: 900812,
        reference: REFERENCE,
        status: "success",
        amount: 10564,
        currency: "ZAR",
        fees: 100,
        split: { formula: { type: "flat", subaccounts: [
          { subaccount_code: "ACCT_SYNTHETIC01", share: 9500 },
        ] } },
      } };
    },
    async fetchSubaccount({ subaccountCode }) {
      calls.push(["subaccount", subaccountCode]);
      return overrides.subaccount ?? { status: true, data: { id: 777, subaccount_code: "ACCT_SYNTHETIC01" } };
    },
    async listSettlements({ subaccountId, page, status }) {
      calls.push(["settlements", subaccountId, page, status]);
      const id = subaccountId === "none" ? 501 : 502;
      const include = !(subaccountId !== "none" && overrides.businessSettlementMissing);
      return { status: true, data: include ? [{ id, status: "success", currency: "ZAR" }] : [], meta: { pageCount: 1 } };
    },
    async listSettlementTransactions({ settlementId, page }) {
      calls.push(["settlement-transactions", settlementId, page]);
      const include = !(settlementId === "502" && overrides.businessTransactionMissing);
      return { status: true, data: include ? [{
        id: 900812, reference: REFERENCE, status: "success", amount: 10564, currency: "ZAR",
      }] : [], meta: { pageCount: 1 } };
    },
  };
}

test("settlement reconciliation records only verified capture, exact split, and both successful bank settlements", async () => {
  const provider = makeProvider();
  const saved = [];
  const repository = { async recordSettlementConfirmation(input) { saved.push(input); return { duplicate: false }; } };
  const result = await reconcileCapturedSettlement({ attempt: attempt(), provider, repository, now: NOW });
  assert.deepEqual(result, {
    settlementState: "confirmed", duplicate: false,
    platformSettlementId: "501", businessSettlementId: "502",
  });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].captureAmountCents, 10564);
  assert.equal(saved[0].platformGrossShareCents, 1064);
  assert.equal(saved[0].businessGrossShareCents, 9500);
  assert.equal(saved[0].reportedProcessorFeeCents, 100);
  assert.equal(saved[0].platformNetSettlementCents, 964);
  assert.equal(saved[0].businessNetSettlementCents, 9500);
  assert.match(saved[0].evidenceSha256, /^[a-f0-9]{64}$/);
});

test("missing, mismatched, or ambiguous provider evidence cannot collect platform fees", async () => {
  const saved = [];
  const repository = { async recordSettlementConfirmation(input) { saved.push(input); } };
  await assert.rejects(
    reconcileCapturedSettlement({ attempt: attempt(), provider: makeProvider({ businessSettlementMissing: true }), repository, now: NOW }),
    /business_settlement_not_confirmed/,
  );
  await assert.rejects(
    reconcileCapturedSettlement({ attempt: attempt(), provider: makeProvider({
      verification: { status: true, data: {
        id: 900812, reference: REFERENCE, status: "success", amount: 10564, currency: "ZAR", fees: 100,
        split: { formula: { type: "flat", subaccounts: [{ subaccount_code: "ACCT_SYNTHETIC01", share: 9499 }] } },
      } },
    }), repository, now: NOW }),
    /provider_split_does_not_match_ledger/,
  );
  await assert.rejects(
    reconcileCapturedSettlement({ attempt: attempt(), provider: makeProvider({
      verification: { status: true, data: {
        id: 900813, reference: REFERENCE, status: "success", amount: 10564, currency: "ZAR", fees: 100,
        split: { formula: { type: "flat", subaccounts: [{ subaccount_code: "ACCT_SYNTHETIC01", share: 9500 }] } },
      } },
    }), repository, now: NOW }),
    /provider_capture_verification_mismatch/,
  );
  await assert.rejects(
    reconcileCapturedSettlement({ attempt: attempt({ paymentState: "capture_ongoing" }), provider: makeProvider(), repository, now: NOW }),
    /payment_not_awaiting_settlement/,
  );
  assert.equal(saved.length, 0);
});

test("provider fees above the platform share leave settlement pending", async () => {
  const pending = attempt({ amountCents: 10000, platformShareCents: 500 });
  const provider = makeProvider();
  const { data } = await provider.verifyTransaction({ reference: REFERENCE });
  provider.verifyTransaction = async () => ({
    status: true, data: { ...data, amount: pending.amountCents, fees: 564 },
  });
  const repository = { recordSettlementConfirmation() { assert.fail("Unexpected confirmation"); } };
  await assert.rejects(
    reconcileCapturedSettlement({ attempt: pending, provider, repository, now: NOW }),
    /provider_processing_fee_invalid/,
  );
  assert.equal(pending.settlementState, "pending");
});

test("reconciliation endpoint is disabled by default and requires its server token", async () => {
  const repository = {
    async getCardAttemptByOrderId() { return attempt(); },
    async recordSettlementConfirmation() { throw new Error("must not be reached"); },
  };
  const provider = makeProvider();
  const handlers = createPaymentHandlers({ repository, provider, now: () => NOW });
  const disabled = await invoke(handlers.reconcile, request());
  assert.equal(disabled.code, 503);

  const enabled = createPaymentHandlers({
    repository,
    provider,
    reconciliationOperationsEnabled: true,
    reconciliationToken: TOKEN,
    now: () => NOW,
  });
  const unauthorized = await invoke(enabled.reconcile, request());
  assert.equal(unauthorized.code, 401);
  const wrongInput = await invoke(enabled.reconcile, request({
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: { orderId: ORDER_ID, settlementId: 501 },
  }));
  assert.equal(wrongInput.code, 400);
});

test("authenticated reconciliation route writes verified evidence once and returns no settlement details", async () => {
  const saved = [];
  const repository = {
    async getCardAttemptByOrderId(orderId) { assert.equal(orderId, ORDER_ID); return attempt(); },
    async recordSettlementConfirmation(input) { saved.push(input); return { duplicate: saved.length > 1 }; },
  };
  const provider = makeProvider();
  const handlers = createPaymentHandlers({
    repository,
    provider,
    reconciliationOperationsEnabled: true,
    reconciliationToken: TOKEN,
    now: () => NOW,
  });
  const first = await invoke(handlers.reconcile, request({ headers: {
    authorization: `Bearer ${TOKEN}`, "content-type": "application/json",
  } }));
  const second = await invoke(handlers.reconcile, request({ headers: {
    authorization: `Bearer ${TOKEN}`, "content-type": "application/json",
  } }));
  assert.equal(first.code, 200);
  assert.equal(first.body.settlementState, "confirmed");
  assert.equal(first.body.platformSettlementId, undefined);
  assert.equal(second.body.duplicate, true);
  assert.equal(saved.length, 2);
});

function request(overrides = {}) {
  return {
    method: "POST",
    headers: { authorization: "Bearer wrong-token", "content-type": "application/json" },
    body: { orderId: ORDER_ID },
    ...overrides,
  };
}

async function invoke(handler, req) {
  const res = {
    code: 200,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.code = code; return this; },
    json(value) { this.body = value; return this; },
  };
  await handler(req, res);
  return res;
}
