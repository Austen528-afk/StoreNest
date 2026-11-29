"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  PaymentRepositoryError,
  assertIsolatedSupabaseEnvironment,
  createPaymentRepository,
  normalizeCaptureStatus,
} = require("../server/paystack/repository.cjs");
const { previewCallbackUrl } = require("../server/paystack/runtime.cjs");

const USER_ID = "00000000-0000-4000-8000-000000000101";
const ORDER_ID = "00000000-0000-4000-8000-000000000401";
const PAYMENT_ID = "00000000-0000-4000-8000-000000000501";
const REFERENCE = "sn-pre-test-order-0001";

function env(overrides = {}) {
  return {
    VERCEL_ENV: "preview",
    VERCEL_GIT_COMMIT_REF: "feat/paystack-card-payments",
    STORENEST_PAYMENT_SUPABASE_URL: "https://dkslrhxristaoenngegx.supabase.co",
    STORENEST_PAYMENT_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_preview_only",
    STORENEST_PAYMENT_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_preview_only",
    ...overrides,
  };
}

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async text() { return JSON.stringify(body); } };
}

test("isolated database configuration requires the payment Preview and rejects production", () => {
  assert.equal(assertIsolatedSupabaseEnvironment(env()).url, "https://dkslrhxristaoenngegx.supabase.co");
  assert.throws(() => assertIsolatedSupabaseEnvironment(env({
    STORENEST_PAYMENT_SUPABASE_URL: "https://cypbjzbagezdelmemuhb.supabase.co",
  })), /only to the isolated payment test project/);
  assert.throws(() => assertIsolatedSupabaseEnvironment(env({ VERCEL_ENV: "production" })), /feature branch Preview/);
  assert.throws(() => assertIsolatedSupabaseEnvironment(env({ VERCEL_GIT_COMMIT_REF: "main" })), /feature branch Preview/);
  assert.throws(() => assertIsolatedSupabaseEnvironment(env({ STORENEST_PAYMENT_SUPABASE_SERVICE_ROLE_KEY: "" })), /isolated Supabase/);
});

test("callback URL uses Vercel's branch-specific Preview domain and rejects non-Vercel hosts", () => {
  assert.equal(
    previewCallbackUrl({ VERCEL_BRANCH_URL: "storenest-git-feat-paystack-card-payments.example.vercel.app" }),
    "https://storenest-git-feat-paystack-card-payments.example.vercel.app/api/paystack/callback",
  );
  assert.equal(previewCallbackUrl({ VERCEL_URL: "localhost:3000" }), undefined);
});

test("user authentication uses the publishable key and user token; privileged calls use the server-only key", async () => {
  const calls = [];
  const repository = createPaymentRepository({
    env: env(),
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith("/auth/v1/user")) return response({ id: USER_ID, email: "person@example.test" });
      if (url.includes("/rpc/storenest_payment_get_attempt_by_reference")) {
        return response([{
          payment_attempt_id: PAYMENT_ID,
          capture_attempt_id: null,
          order_id: ORDER_ID,
          provider_reference: REFERENCE,
          payment_state: "funds_reserved",
          settlement_state: "not_started",
          payment_amount_cents: 10564,
          order_subtotal_cents: 10000,
          customer_price_adjustment_cents: 564,
          current_store_commission_cents: 500,
          recovered_fee_cents: 0,
          expected_platform_share_cents: 1064,
          expected_business_share_cents: 9500,
          business_subaccount_code: "ACCT_Synthetic01",
          authorization_expires_at: "2026-12-04T12:00:00.000Z",
          captured_at: "2026-11-28T11:00:00.000Z",
        }]);
      }
      throw new Error("Unexpected request");
    },
  });

  const user = await repository.authenticateUser("user-access-token-with-enough-length");
  assert.deepEqual(user, { id: USER_ID, email: "person@example.test" });
  assert.equal(calls[0].options.headers.apikey, "sb_publishable_preview_only");
  assert.equal(calls[0].options.headers.Authorization, "Bearer user-access-token-with-enough-length");

  const attempt = await repository.getCardAttemptByReference(REFERENCE);
  assert.equal(attempt.paymentAttemptId, PAYMENT_ID);
  assert.equal(attempt.amountCents, 10564);
  assert.equal(attempt.businessShareCents, 9500);
  assert.equal(attempt.capturedAt, "2026-11-28T11:00:00.000Z");
  assert.equal(calls[1].options.headers.apikey, "sb_secret_preview_only");
  assert.equal(Object.hasOwn(calls[1].options.headers, "Authorization"), false);
});

test("legacy JWT service role keys use Authorization while new Supabase secret keys stay in apikey only", async () => {
  const calls = [];
  const repository = createPaymentRepository({
    env: env({ STORENEST_PAYMENT_SUPABASE_SERVICE_ROLE_KEY: "eyJlegacy-service-role-jwt" }),
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return response([]);
    },
  });
  await repository.getCardAttemptByReference(REFERENCE);
  assert.equal(calls[0].options.headers.apikey, "eyJlegacy-service-role-jwt");
  assert.equal(calls[0].options.headers.Authorization, "Bearer eyJlegacy-service-role-jwt");
});

test("REST ownership checks do not expose an order to a different customer or owner", async () => {
  const repository = createPaymentRepository({
    env: env(),
    fetchImpl: async (url) => {
      if (url.includes("/storefront_orders?")) return response([{
        id: ORDER_ID,
        business_id: "00000000-0000-4000-8000-000000000301",
        customer_user_id: USER_ID,
        payment_method: "card",
        payment_status: "pending",
        status: "new",
        subtotal: "100.00",
      }]);
      if (url.includes("/businesses?")) return response([{
        id: "00000000-0000-4000-8000-000000000301",
        owner_id: "00000000-0000-4000-8000-000000000102",
      }]);
      throw new Error("Unexpected request");
    },
  });
  assert.equal(await repository.getCustomerOrder(ORDER_ID, USER_ID).then(row => row.actorRole), "customer");
  assert.equal(await repository.getCustomerOrder(ORDER_ID, "00000000-0000-4000-8000-000000000103"), null);
  assert.equal(await repository.getBusinessOrder(ORDER_ID, "00000000-0000-4000-8000-000000000102").then(row => row.actorRole), "business_owner");
  assert.equal(await repository.getBusinessOrder(ORDER_ID, USER_ID), null);
});

test("invalid ids and unsupported provider capture results fail closed", async () => {
  let calls = 0;
  const repository = createPaymentRepository({
    env: env(),
    fetchImpl: async () => { calls += 1; return response([]); },
  });
  await assert.rejects(repository.getCardAttemptByOrderId("bad"), /Invalid order id/);
  assert.equal(calls, 0);
  assert.equal(normalizeCaptureStatus("success"), "captured");
  assert.equal(normalizeCaptureStatus("ongoing"), "ongoing");
  assert.equal(normalizeCaptureStatus("failed"), "failed");
  assert.throws(() => normalizeCaptureStatus("unknown"), PaymentRepositoryError);
});

test("settlement evidence maps to the exact server-only database RPC arguments", async () => {
  let call;
  const repository = createPaymentRepository({
    env: env(),
    fetchImpl: async (url, options) => {
      call = { url, body: JSON.parse(options.body) };
      return response([{ payment_attempt_id: PAYMENT_ID, settlement_state: "confirmed", duplicate: false }]);
    },
  });
  const saved = await repository.recordSettlementConfirmation({
    paymentAttemptId: PAYMENT_ID,
    eventId: "settlement:900812:501:502",
    reference: REFERENCE,
    transactionId: "900812",
    captureAmountCents: 10564,
    currency: "ZAR",
    platformGrossShareCents: 1064,
    businessGrossShareCents: 9500,
    platformNetSettlementCents: 964,
    businessNetSettlementCents: 9500,
    reportedProcessorFeeCents: 100,
    platformSettlementId: "501",
    platformSettlementStatus: "success",
    businessSettlementId: "502",
    businessSettlementStatus: "success",
    businessSubaccountCode: "ACCT_Synthetic01",
    evidenceSha256: "a".repeat(64),
  });
  assert.equal(saved.settlement_state, "confirmed");
  assert.equal(call.url.endsWith("/rpc/storenest_payment_record_settlement_confirmation"), true);
  assert.equal(call.body.p_payment_attempt_id, PAYMENT_ID);
  assert.equal(call.body.p_provider_reference, REFERENCE);
  assert.equal(call.body.p_business_net_settlement_cents, 9500);
  assert.equal(call.body.p_business_subaccount_code, "ACCT_Synthetic01");
  assert.equal(Object.hasOwn(call.body, "paymentAttemptId"), false);
});
