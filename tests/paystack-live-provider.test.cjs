"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createLivePilotProvider } = require("../server/paystack/live-provider.cjs");
const { getPaymentAccess } = require("../server/paystack/mode.cjs");
const env = {
  VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main",
  PAYSTACK_PAYMENT_MODE: "live", PAYSTACK_TEST_MODE: "false",
  PAYSTACK_LIVE_SECRET_KEY: ["sk", "live", "synthetic_only"].join("_"),
  PAYSTACK_LIVE_PREAUTHORIZATION_APPROVAL_REFERENCE: "synthetic_approval",
  STORENEST_LIVE_PAYMENT_SUPABASE_URL: "https://cypbjzbagezdelmemuhb.supabase.co",
  STORENEST_LIVE_PAYMENT_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic_value",
  STORENEST_LIVE_PAYMENT_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_synthetic_value",
  STORENEST_LIVE_PILOT_ENABLED: "true",
  STORENEST_LIVE_PILOT_SUBACCOUNT_CODE: "ACCT_synthetic01",
  STORENEST_LIVE_PILOT_BUSINESS_ID: "00000000-0000-4000-8000-000000000001",
  PAYSTACK_LIVE_PRICING_POLICY_REFERENCE: "synthetic_pricing"
};
const payload = {
  email: "customer@example.invalid", amount: 1000, currency: "ZAR",
  reference: "pilot12345", expire_action: "release", expire_after_days: 5,
  split: {
    name: "pilot", type: "flat", currency: "ZAR", bearer_type: "account",
    subaccounts: [{subaccount: env.STORENEST_LIVE_PILOT_SUBACCOUNT_CODE, share: 950}]
  },
  bearer: "account",
  metadata: {
    order_id: "00000000-0000-4000-8000-000000000003",
    business_id: env.STORENEST_LIVE_PILOT_BUSINESS_ID,
    goods_subtotal_cents: 1000,
    approved_customer_price_adjustment_cents: 0,
    pricing_approval_reference: "synthetic_pricing",
    storenest_commission_and_recovery_cents: 50,
    expected_platform_gross_share_cents: 50
  }
};
test("valid pilot initialization calls only the Paystack preauthorization endpoint", async () => {
  const calls = [];
  const provider = createLivePilotProvider({env,fetchImpl:async (url, opts) => {
    calls.push({url,method:opts.method,redirect:opts.redirect,body:JSON.parse(opts.body)});
    return {ok:true,text:async () => JSON.stringify({
      status:true,data:{reference:payload.reference,authorization_url:"https://checkout.paystack.com/synthetic"}
    })};
  }});
  assert.deepEqual(Object.keys(provider),["initializePreauthorization"]);
  const result = await provider.initializePreauthorization(payload);
  assert.equal(result.data.reference,payload.reference);
  assert.equal(calls.length,1);
  assert.equal(calls[0].method,"POST");
  assert.equal(calls[0].url,"https://api.paystack.co/preauthorization/initialize");
  assert.deepEqual(getPaymentAccess(env),{mode:"live",allowed:false});
});
test("invalid business, amount or split blocks provider requests",async () => {
  let called = 0;
  const provider = createLivePilotProvider({env,fetchImpl:async () => {called++;throw Error("not allowed");}});
  for (const change of [
    {amount:3000},
    {metadata:{...payload.metadata,business_id:"00000000-0000-4000-8000-000000000004"}},
    {split:{...payload.split,subaccounts:[{subaccount:"ACCT_other",share:950}]}},
    {split:{...payload.split,subaccounts:[{subaccount:env.STORENEST_LIVE_PILOT_SUBACCOUNT_CODE,share:900}]}}
  ]) await assert.rejects(provider.initializePreauthorization({...payload,...change}));
  assert.equal(called,0);
});
test("missing live config or disabled pilot blocks construction",()=>{
  assert.throws(()=>createLivePilotProvider({env:{...env,STORENEST_LIVE_PILOT_ENABLED:"false"}}));
  assert.throws(()=>createLivePilotProvider({env:{...env,VERCEL_ENV:"preview"}}));
});
