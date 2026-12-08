"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createLivePilotInitialization } = require("../server/paystack/live-pilot-runtime.cjs");
const { getPaymentAccess } = require("../server/paystack/mode.cjs");

const businessId = "00000000-0000-4000-8000-000000000001";
const customerId = "00000000-0000-4000-8000-000000000002";
const orderId = "00000000-0000-4000-8000-000000000003";
const env = {
  VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main",
  PAYSTACK_PAYMENT_MODE: "live", PAYSTACK_TEST_MODE: "false",
  PAYSTACK_LIVE_SECRET_KEY: ["sk", "live", "synthetic_only"].join("_"),
  PAYSTACK_LIVE_PREAUTHORIZATION_APPROVAL_REFERENCE: "synthetic_approval",
  STORENEST_LIVE_PAYMENT_SUPABASE_URL: "https://cypbjzbagezdelmemuhb.supabase.co",
  STORENEST_LIVE_PAYMENT_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic_value",
  STORENEST_LIVE_PAYMENT_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_synthetic_value",
  STORENEST_LIVE_PILOT_ENABLED: "true",
  STORENEST_LIVE_PILOT_BUSINESS_ID: businessId,
  STORENEST_LIVE_PILOT_CUSTOMER_USER_ID: customerId,
  STORENEST_LIVE_PILOT_APPROVAL_REFERENCE: "synthetic_pilot_approval",
};
const order = {
  id: orderId, business_id: businessId, businessSlug: "dinos",
  customer_user_id: customerId, payment_method: "card", status: "new",
  payment_status: "unpaid", subtotal: "10.00", currency: "ZAR"
};
const response = () => ({
  headers: {}, statusCode: 200, setHeader(name, value) { this.headers[name] = value; },
  status(status) { this.statusCode = status; return this; },
  json(body) { this.body = body; return this; },
});

test("live pilot runtime cannot be composed while pilot is disabled", () => {
  assert.throws(() => createLivePilotInitialization({env: {...env, STORENEST_LIVE_PILOT_ENABLED: "false"}}), /disabled/);
  assert.throws(() => createLivePilotInitialization({env: {...env, PAYSTACK_PAYMENT_MODE: "test"}}));
});

test("composed runtime provides only initialize and rejects another merchant before writes", async () => {
  let attempts = 0, providerCalls = 0;
  const repository = {
    authenticateUser: async () => ({id: customerId, email: "fake@example.invalid"}),
    getCustomerOrder: async () => ({...order, businessSlug: "other-merchant"}),
    getCardAttemptByOrderId: async () => { attempts++; return null; },
    createCardPaymentAttempt: async () => { attempts++; return null; }
  };
  const provider = { initializePreauthorization: async () => { providerCalls++; throw Error("unsafe"); } };
  const runtime = createLivePilotInitialization({
    env, repository, provider, pricingResolver: async () => { throw Error("unsafe pricing"); },
    callbackUrl: "https://storenest-eight.vercel.app/api/paystack?operation=callback"
  });
  assert.deepEqual(Object.keys(runtime), ["initialize"]);
  assert.equal(runtime.capture, undefined);
  const req = {
    method: "POST",
    headers: {
      origin: "https://storenest-eight.vercel.app", host: "storenest-eight.vercel.app",
      "content-type": "application/json",
      authorization: "Bearer synthetic_token_for_testing_12345"
    },
    body: {orderId}
  };
  const res = response();
  await runtime.initialize(req, res);
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.body, {error: "pilot_order_not_allowed"});
  assert.equal(attempts, 0);
  assert.equal(providerCalls, 0);
  assert.deepEqual(getPaymentAccess(env), {mode: "live", allowed: false});
});

test("default live provider is wired but pilot rejection prevents all Paystack calls", async () => {
  let networkCalls = 0;
  let ledgerCalls = 0;
  const liveEnv = {
    ...env,
    STORENEST_LIVE_PILOT_SUBACCOUNT_CODE: "ACCT_synthetic01",
    PAYSTACK_LIVE_PRICING_POLICY_REFERENCE: "synthetic_pricing"
  };
  const repository = {
    authenticateUser: async () => ({id: customerId, email: "example@test.invalid"}),
    getCustomerOrder: async () => ({...order, businessSlug: "not-dinos"}),
    getCardAttemptByOrderId: async () => { ledgerCalls++; return null; },
    createCardPaymentAttempt: async () => { ledgerCalls++; return null; }
  };
  const runtime = createLivePilotInitialization({
    env: liveEnv, repository,
    fetchImpl: async () => { networkCalls++; throw Error("unexpected request"); },
    pricingResolver: async () => { throw Error("pricing reached unexpectedly"); },
    callbackUrl: "https://storenest-eight.vercel.app/api/paystack?operation=callback"
  });
  assert.deepEqual(Object.keys(runtime), ["initialize"]);
  const res = response();
  await runtime.initialize({method:"POST",headers:{
    origin:"https://storenest-eight.vercel.app",host:"storenest-eight.vercel.app",
    "content-type":"application/json",
    authorization:"Bearer synthetic_token_for_testing_12345"
  },body:{orderId}},res);
  assert.equal(res.statusCode,403);
  assert.equal(ledgerCalls,0);
  assert.equal(networkCalls,0);
  assert.deepEqual(getPaymentAccess(liveEnv), {mode:"live",allowed:false});
});

test("production repository exposes only initialization and reservation methods", () => {
  const { createLivePaymentRepository } = require("../server/paystack/live-repository.cjs");
  const liveEnv = {
    ...env,
    STORENEST_LIVE_PILOT_SUBACCOUNT_CODE: "ACCT_synthetic01",
    PAYSTACK_LIVE_PRICING_POLICY_REFERENCE: "synthetic_pricing"
  };
  const repo = createLivePaymentRepository({
    env: liveEnv,
    fetchImpl: async () => { throw Error("No network request expected"); }
  });
  assert.deepEqual(Object.keys(repo).sort(), [
    "authenticateUser", "createCardPaymentAttempt",
    "getCardAttemptByOrderId", "getCardAttemptByReference", "getCustomerOrder",
    "recordCardFundsReserved"
  ].sort());
  for (const forbidden of [
    "claimCaptureForCompletedCollection", "recordCardFundsReserved",
    "recordSettlementConfirmation", "recordSettlementFailure",
    "recordCardAuthorizationRelease", "recordCardResolution"
  ]) assert.equal(repo[forbidden], undefined, forbidden);
  assert.deepEqual(getPaymentAccess(liveEnv), { mode: "live", allowed: false });
});
