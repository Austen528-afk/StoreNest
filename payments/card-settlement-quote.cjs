"use strict";

// Isolated financial quote prototype. No provider calls, database writes, or live-payment authorization.
// Inputs must eventually come from server-validated order and ledger snapshots.
function quoteCardSettlement(orders) {
  // Test model only: local cards, 2.9% + 100 cents, excluding provider VAT.
  // Never use this quote to initiate a live charge.
  if (!Array.isArray(orders) || orders.length === 0 || orders.length > 100) throw new Error("Invalid order list");
  const seen = new Set(), accounts = new Set();
  let subtotal = 0n, commission = 0n, recovered = 0n, payout = 0n;
  const allocations = orders.map(order => {
    if (!order || typeof order.businessId !== "string" || !order.businessId.trim() || seen.has(order.businessId)) throw new Error("Invalid or duplicate business");
    if (typeof order.subaccount !== "string" || !/^ACCT_[A-Za-z0-9]+$/.test(order.subaccount) || accounts.has(order.subaccount)) throw new Error("Invalid or duplicate subaccount");
    if (!Number.isSafeInteger(order.subtotalCents) || order.subtotalCents <= 0 || order.subtotalCents > 100000000) throw new Error("Invalid subtotal");
    const debt = order.outstandingCents ?? 0;
    if (!Number.isSafeInteger(debt) || debt < 0) throw new Error("Invalid outstanding fee");
    seen.add(order.businessId); accounts.add(order.subaccount);
    const base = BigInt(order.subtotalCents);
    const current = (base * 5n + 50n) / 100n;
    const net = base - current;
    const recovery = BigInt(debt) < net ? BigInt(debt) : net;
    const businessPayout = net - recovery;
    subtotal += base; commission += current; recovered += recovery; payout += businessPayout;
    return { businessId: order.businessId, subaccount: order.subaccount, subtotalCents: Number(base), commissionCents: Number(current), recoveredCents: Number(recovery), payoutCents: Number(businessPayout), remainingOutstandingCents: Number(BigInt(debt)-recovery) };
  });
  const processingFee = gross => (gross * 29n + 500n) / 1000n + 100n;
  let gross = (subtotal + 100n) * 1000n / 971n;
  while (gross - processingFee(gross) < subtotal) gross++;
  while (gross > 0n && gross - 1n - processingFee(gross - 1n) >= subtotal) gross--;
  const fee = processingFee(gross);
  if (gross !== subtotal + fee || subtotal !== payout + commission + recovered) throw new Error("Unbalanced settlement");
  return { model: "test-local-card-excluding-provider-vat", subtotalCents: Number(subtotal), customerTotalCents: Number(gross), processingFeeCents: Number(fee), commissionCents: Number(commission), recoveredCents: Number(recovered), businessPayoutCents: Number(payout), allocations };
}

module.exports = { quoteCardSettlement };
