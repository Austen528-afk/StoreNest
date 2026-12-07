"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

test("integration Preview excludes authenticated and payment API requests from cache", () => {
  const source = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  assert.match(source, /isApiPath\(url\.pathname\)/);
  assert.match(source, /request\.headers\?\.has\("authorization"\)/);
  assert.match(source, /if\(url\.pathname==="\/storefront\.html"\)networkFirst/);
  assert.match(source, /networkFirst\(event,request,request\)/);
});

test("integration Preview customer and owner access require isolated DEMO S config", () => {
  const customer = fs.readFileSync(path.join(root, "customer-auth.js"), "utf8");
  const owner = fs.readFileSync(path.join(root, "business-owner.html"), "utf8");
  for (const source of [customer,owner]) {
    assert.match(source, /git-feat-paystack-main-integration-/);
    assert.match(source, /payment-preview/);
    assert.match(source, /dkslrhxristaoenngegx\.supabase\.co/);
    assert.match(source, /\/api\/storefront-config/);
  }
});

test("provider rejection logs preserve validation detail without exposing account data", async (t) => {
  const { createPaystackTestClient } = require("../server/paystack/client.cjs");
  const warning = t.mock.method(console, "warn", () => {});
  const env = {
    PAYSTACK_TEST_MODE: "true", PAYSTACK_SECRET_KEY: "sk_test_fixture",
    PAYSTACK_PREAUTHORIZATION_APPROVAL_REFERENCE: "fixture",
    PAYSTACK_PRICING_POLICY_STATUS: "confirmed", PAYSTACK_PRICING_POLICY_REFERENCE: "test-policy",
    PAYSTACK_PREAUTH_FEE_BEARER: "account",
    VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feat/paystack-card-payments",
  };
  const cases = [
    { status: 404, message: "Transaction reference not found: private fixture text",
      reason: "reference_not_found", providerMessage: "transaction reference not found", providerCode: null },
    { status: 400, message: "Email Address is required", code: "missing_params",
      reason: "provider_rejected", providerMessage: "email address is required", providerCode: "missing_params" },
    { status: 400, message: "Invalid email address supplied. Ada Smith ada@example.test 4111111111111111 sk_test_private\nBearer private",
      code: "private_token", reason: "split_rejected", providerMessage: "invalid email address supplied [redacted]",
      providerCode: "[redacted]" },
    { status: 400, message: { email: "private@example.test" }, code: { token: "private" },
      reason: "provider_rejected", providerMessage: null, providerCode: "[redacted]" },
  ];
  const splitField = "split.subaccounts[0].share";
  const comparison = " must be less than or equal to ";
  const rangeCases = [
    { subject: '"expire_after_days"', limit: "7.", fields: { validationField: "expire_after_days", validationMaximum: 7 } },
    { subject: "expire_after_days", limit: "3", fields: { validationField: "expire_after_days" } },
    { subject: "amount", limit: "123456", fields: { validationField: "amount" } },
    { subject: splitField, limit: "10000", fields: { validationField: splitField, validationMaximum: 10000 } },
    { subject: "'split.subaccounts.0.share'", limit: "10000", fields: { validationField: splitField, validationMaximum: 10000 } },
    { subject: splitField, limit: "9500", fields: { validationField: splitField } },
    { subject: "unknown_field", limit: "7" },
    { subject: "split.subaccounts[123456].share", limit: "10000" },
    { subject: "customer@example.test", limit: "7" },
    { subject: "amount", limit: "4111111111111111" },
    { subject: "amount", limit: "7: sk_test_private" },
    { subject: "amount", limit: "7\nBearer private" },
    { subject: "amount", limit: "7 https://example.test/?token=private" },
    { subject: "amount", limit: "000007" },
    { subject: '"expire_after_days', limit: "7" },
    { subject: "amount", limit: "7".repeat(200) },
    { subject: "expire_after_days", limit: "7", status: 401 },
    { subject: "expire_after_days", limit: "7", code: "invalid_amount" },
    { subject: "expire_after_days", limit: "7", operation: "verify" },
  ];
  for (const { subject, limit, fields, status = 400, code = "invalid_params", operation } of rangeCases) {
    const plainField = ["amount", "expire_after_days"].includes(subject) ? subject : "[redacted]";
    cases.push({ status, code, operation, message: subject + comparison + limit, fields,
      providerCode: code, providerMessage: plainField + comparison + "[redacted]",
      reason: (subject.includes("split") || limit.includes("Bearer")) ? "split_rejected" : "provider_rejected" });
  }
  for (const sample of cases) {
    const { status, message, code, reason, providerMessage, providerCode } = sample;
    const client = createPaystackTestClient({ env, fetchImpl: async () =>
      Response.json({ status: false, message, code, meta: { nextStep: "private" } }, { status }) });
    const operation = sample.operation ?? (status === 404 ? "verify" : "initialize");
    const request = operation === "verify" ? client.verifyPreauthorization({ reference: "fixture-reference" })
      : client.initializePreauthorization({
        reference: "fixture-reference", amount: 10000, currency: "ZAR", expire_action: "release",
        expire_after_days: 5, bearer: "account",
        split: { type: "flat", currency: "ZAR", bearer_type: "account",
          subaccounts: [{ subaccount: "ACCT_Fixture", share: 9500 }] },
        metadata: { goods_subtotal_cents: 10000, approved_customer_price_adjustment_cents: 0,
          expected_platform_gross_share_cents: 500, storenest_commission_and_recovery_cents: 500,
          pricing_approval_reference: "test-policy" },
      });
    await assert.rejects(request,
      { message: `Paystack request failed (${status})` });
    assert.deepEqual(warning.mock.calls.at(-1).arguments, ["Paystack Test Mode response", {
      operation, httpStatus: status, reason, providerMessage, providerCode, ...sample.fields,
    }]);
  }
});
