"use strict";

const crypto = require("node:crypto");

const MAX_PAGES = 10;
const PAGE_SIZE = 100;

class SettlementEvidenceError extends Error {
  constructor(code, status = 409) {
    super(code);
    this.name = "SettlementEvidenceError";
    this.code = code;
    this.status = status;
  }
}

async function reconcileCapturedSettlement({ attempt, provider, repository, now = Date.now() }) {
  validateAttempt(attempt, now);
  if (!provider || typeof provider.verifyTransaction !== "function"
      || typeof provider.fetchSubaccount !== "function"
      || typeof provider.listSettlements !== "function"
      || typeof provider.listSettlementTransactions !== "function") {
    throw new SettlementEvidenceError("settlement_provider_capability_missing", 503);
  }
  if (!repository || typeof repository.recordSettlementConfirmation !== "function") {
    throw new SettlementEvidenceError("settlement_repository_unavailable", 503);
  }

  const verification = await provider.verifyTransaction({ idOrReference: attempt.reference });
  const transaction = verification?.data;
  validateCapturedTransaction(transaction, attempt);
  const verifiedBusinessShareCents = verifiedFlatSubaccountShare(transaction.split, attempt.subaccountCode);
  if (verifiedBusinessShareCents !== attempt.businessShareCents) {
    throw new SettlementEvidenceError("provider_split_does_not_match_ledger");
  }

  const subaccount = await provider.fetchSubaccount({ subaccountCode: attempt.subaccountCode });
  if (subaccount?.status !== true
      || subaccount.data?.subaccount_code !== attempt.subaccountCode
      || !Number.isSafeInteger(Number(subaccount.data?.id))
      || Number(subaccount.data.id) <= 0) {
    throw new SettlementEvidenceError("provider_subaccount_identity_unverified");
  }

  const from = new Date(Date.parse(attempt.capturedAt)).toISOString();
  const to = new Date(now).toISOString();
  const [platformMatches, businessMatches] = await Promise.all([
    findSuccessfulSettlementEntries(provider, {
      reference: attempt.reference,
      providerTransactionId: attempt.providerTransactionId,
      from,
      to,
      subaccountId: "none",
    }),
    findSuccessfulSettlementEntries(provider, {
      reference: attempt.reference,
      providerTransactionId: attempt.providerTransactionId,
      from,
      to,
      subaccountId: String(subaccount.data.id),
    }),
  ]);

  const platform = requireSingleSettlement(platformMatches, "platform");
  const business = requireSingleSettlement(businessMatches, "business");
  // A matching reference alone is insufficient: the settled transaction must
  // also match the captured amount on both independent settlement records.
  for (const match of [platform, business]) {
    if (!Number.isSafeInteger(match.transaction.amount) ||
        match.transaction.amount !== attempt.amountCents) {
      throw new SettlementEvidenceError("provider_settlement_amount_mismatch");
    }
    if (match.transaction.id != null &&
        String(match.transaction.id) !== attempt.providerTransactionId) {
      throw new SettlementEvidenceError("provider_settlement_transaction_mismatch");
    }
  }
  const platformSettlementId = String(platform.settlement.id);
  const businessSettlementId = String(business.settlement.id);
  if (platformSettlementId === businessSettlementId) {
    throw new SettlementEvidenceError("independent_settlement_accounts_not_verified");
  }

  const reportedProcessorFeeCents = Number(transaction.fees);
  const platformNetSettlementCents = attempt.platformShareCents - reportedProcessorFeeCents;
  if (!Number.isSafeInteger(reportedProcessorFeeCents) || reportedProcessorFeeCents < 0
      || platformNetSettlementCents < 0) {
    throw new SettlementEvidenceError("provider_processing_fee_invalid");
  }

  const evidence = {
    transaction: {
      provider_transaction_id: attempt.providerTransactionId,
      reference: transaction.reference,
      status: transaction.status,
      amount: transaction.amount,
      currency: transaction.currency,
      fees: transaction.fees,
      split: transaction.split,
    },
    platformSettlement: compactSettlementEvidence(platform),
    businessSettlement: compactSettlementEvidence(business),
    subaccountCode: attempt.subaccountCode,
  };
  const evidenceSha256 = crypto.createHash("sha256").update(JSON.stringify(evidence)).digest("hex");
  const eventId = `settlement:${attempt.providerTransactionId}:${platformSettlementId}:${businessSettlementId}`;
  const recorded = await repository.recordSettlementConfirmation({
    paymentAttemptId: attempt.paymentAttemptId,
    eventId,
    reference: attempt.reference,
    transactionId: attempt.providerTransactionId,
    captureAmountCents: attempt.amountCents,
    currency: "ZAR",
    platformGrossShareCents: attempt.platformShareCents,
    businessGrossShareCents: attempt.businessShareCents,
    platformNetSettlementCents,
    businessNetSettlementCents: attempt.businessShareCents,
    reportedProcessorFeeCents,
    platformSettlementId,
    platformSettlementStatus: platform.settlement.status,
    businessSettlementId,
    businessSettlementStatus: business.settlement.status,
    businessSubaccountCode: attempt.subaccountCode,
    evidenceSha256,
  });

  return Object.freeze({
    settlementState: "confirmed",
    duplicate: recorded?.duplicate === true,
    platformSettlementId,
    businessSettlementId,
  });
}

function validateAttempt(attempt, now) {
  if (!attempt || attempt.paymentState !== "payment_captured"
      || !["pending", "failed"].includes(attempt.settlementState)) {
    throw new SettlementEvidenceError("payment_not_awaiting_settlement");
  }
  if (typeof attempt.paymentAttemptId !== "string" || typeof attempt.reference !== "string"
      || typeof attempt.providerTransactionId !== "string" || !attempt.providerTransactionId
      || typeof attempt.subaccountCode !== "string" || !/^ACCT_[A-Za-z0-9]+$/.test(attempt.subaccountCode)) {
    throw new SettlementEvidenceError("captured_payment_evidence_incomplete");
  }
  for (const [label, value] of [
    ["captured amount", attempt.amountCents],
    ["platform share", attempt.platformShareCents],
    ["business share", attempt.businessShareCents],
  ]) {
    if (!Number.isSafeInteger(value) || value < 0) throw new SettlementEvidenceError(`invalid_${label.replaceAll(" ", "_")}`);
  }
  if (attempt.amountCents < 100 || attempt.platformShareCents + attempt.businessShareCents !== attempt.amountCents) {
    throw new SettlementEvidenceError("captured_allocation_does_not_balance");
  }
  const capturedAt = Date.parse(attempt.capturedAt ?? "");
  if (!Number.isFinite(capturedAt) || capturedAt > now) throw new SettlementEvidenceError("capture_timestamp_missing");
}

function validateCapturedTransaction(transaction, attempt) {
  if (!transaction || transaction.status !== "success"
      || String(transaction.reference) !== attempt.reference
      || String(transaction.id) !== attempt.providerTransactionId
      || transaction.currency !== "ZAR"
      || Number(transaction.amount) !== attempt.amountCents
      || !Number.isSafeInteger(Number(transaction.fees))) {
    throw new SettlementEvidenceError("provider_capture_verification_mismatch");
  }
}

function verifiedFlatSubaccountShare(split, subaccountCode) {
  const formula = split?.formula ?? split;
  if (formula?.type !== "flat" || !Array.isArray(formula.subaccounts)) {
    throw new SettlementEvidenceError("provider_flat_split_evidence_missing");
  }
  const rows = formula.subaccounts.filter(row => {
    const code = row?.subaccount_code ?? row?.subaccount?.subaccount_code ?? row?.subaccount;
    return code === subaccountCode;
  });
  if (rows.length !== 1 || !Number.isSafeInteger(rows[0].share) || rows[0].share < 0) {
    throw new SettlementEvidenceError("provider_subaccount_share_unverified");
  }
  return rows[0].share;
}

async function findSuccessfulSettlementEntries(provider, {
  reference, providerTransactionId, from, to, subaccountId,
}) {
  const summaries = await getAllPages(
    (page, perPage) => provider.listSettlements({
      page, perPage, from, to, subaccountId, status: "success",
    }),
    value => value?.data,
    value => value?.meta?.pageCount,
  );
  const matches = [];
  for (const settlement of summaries) {
    if (settlement?.status !== "success" || settlement.currency !== "ZAR"
        || !Number.isSafeInteger(Number(settlement.id)) || Number(settlement.id) <= 0) continue;
    const transactions = await getAllPages(
      (page, perPage) => provider.listSettlementTransactions({ settlementId: String(settlement.id), page, perPage }),
      value => value?.data,
      value => value?.meta?.pageCount,
    );
    for (const transaction of transactions) {
      if (String(transaction?.reference) === reference
          && String(transaction?.id) === providerTransactionId
          && transaction?.status === "success"
          && transaction?.currency === "ZAR") {
        matches.push({ settlement, transaction });
      }
    }
  }
  return matches;
}

async function getAllPages(fetchPage, getRows, getPageCount) {
  const first = await fetchPage(1, PAGE_SIZE);
  if (first?.status !== true || !Array.isArray(getRows(first))) {
    throw new SettlementEvidenceError("provider_settlement_response_invalid", 503);
  }
  const pageCount = getPageCount(first) ?? 1;
  if (!Number.isSafeInteger(pageCount) || pageCount < 1 || pageCount > MAX_PAGES) {
    throw new SettlementEvidenceError("provider_settlement_page_limit_exceeded", 503);
  }
  const rows = [...getRows(first)];
  for (let page = 2; page <= pageCount; page += 1) {
    const next = await fetchPage(page, PAGE_SIZE);
    if (next?.status !== true || !Array.isArray(getRows(next))) {
      throw new SettlementEvidenceError("provider_settlement_response_invalid", 503);
    }
    rows.push(...getRows(next));
  }
  return rows;
}

function requireSingleSettlement(matches, account) {
  if (matches.length === 0) throw new SettlementEvidenceError(`${account}_settlement_not_confirmed`, 202);
  if (matches.length !== 1) throw new SettlementEvidenceError(`${account}_settlement_ambiguous`);
  return matches[0];
}

function compactSettlementEvidence(match) {
  return {
    settlement: {
      id: match.settlement.id,
      status: match.settlement.status,
      currency: match.settlement.currency,
      total_amount: match.settlement.total_amount,
      effective_amount: match.settlement.effective_amount,
      total_fees: match.settlement.total_fees,
      total_processed: match.settlement.total_processed,
    },
    transaction: {
      reference: match.transaction.reference,
      status: match.transaction.status,
      amount: match.transaction.amount,
      currency: match.transaction.currency,
    },
  };
}

module.exports = {
  SettlementEvidenceError,
  findSuccessfulSettlementEntries,
  reconcileCapturedSettlement,
  verifiedFlatSubaccountShare,
};
