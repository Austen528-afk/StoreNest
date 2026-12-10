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
  PAYSTACK_LIVE_SECRET_KEY: ["sk","live","synthetic_only"].join("_"),
  PAYSTACK_LIVE_PREAUTHORIZATION_APPROVAL_REFERENCE: "synthetic_approval",
  STORENEST_LIVE_PAYMENT_SUPABASE_URL: "https://cypbjzbagezdelmemuhb.supabase.co",
  STORENEST_LIVE_PAYMENT_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic_value",
  STORENEST_LIVE_PAYMENT_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_synthetic_value",
  STORENEST_LIVE_PILOT_ENABLED: "true",
  STORENEST_LIVE_PILOT_BUSINESS_ID: businessId,
  STORENEST_LIVE_PILOT_CUSTOMER_USER_ID: customerId,
  STORENEST_LIVE_PILOT_APPROVAL_REFERENCE: "synthetic_pilot_approval",
  STORENEST_LIVE_PILOT_SUBACCOUNT_CODE: "ACCT_synthetic01",
  PAYSTACK_LIVE_PRICING_POLICY_REFERENCE: "synthetic_pricing"
};
const pricingResolver = async () => ({
  status: "confirmed", approvalReference: "synthetic_pricing",
  providerFeeBearer: "account", customerPriceAdjustmentCents: 0
});
const callbackUrl = "https://storenest-eight.vercel.app/api/paystack/callback";
const req = () => ({
  method:"POST",headers:{
    host:"storenest-eight.vercel.app",
    origin:"https://storenest-eight.vercel.app",
    "content-type":"application/json",
    authorization:"Bearer synthetic_customer_token_for_testing_123"
  },body:{orderId}
});
function res() {
  return {
    statusCode:0,headers:{},
    setHeader(k,v){this.headers[k]=v;},
    status(n){this.statusCode=n;return this;},
    json(v){this.body=v;return this;}
  };
}
function mockFetch({slug="dinos",ownerId=customerId,accountId=customerId,amount=10,card=true}={}) {
  const calls=[];
  async function fetchImpl(input,init) {
    const url=new URL(input);
    calls.push({origin:url.origin,path:url.pathname,method:init.method || "GET"});
    assert(["https://cypbjzbagezdelmemuhb.supabase.co","https://api.paystack.co"].includes(url.origin));
    let data;
    if(url.pathname==="/auth/v1/user") {
      data={id:accountId,email:"customer@example.invalid"};
    } else if(url.pathname==="/rest/v1/storefront_orders") {
      data=[{id:orderId,business_id:businessId,customer_user_id:customerId,
        payment_method:card?"card":"cash",payment_status:"unpaid",status:"new",subtotal:amount.toFixed(2)}];
    } else if(url.pathname==="/rest/v1/businesses") {
      data=[{id:businessId,owner_id:ownerId,slug}];
    } else if(url.pathname==="/rest/v1/rpc/storenest_payment_get_attempt_by_order") {
      data=[];
    } else if(url.pathname==="/rest/v1/rpc/storenest_payment_create_attempt") {
      const body=JSON.parse(init.body);
      data=[{
        payment_attempt_id:"00000000-0000-4000-8000-000000000004",
        provider_reference:body.p_provider_reference,
        amount_cents:amount*100,order_subtotal_cents:amount*100,
        customer_price_adjustment_cents:0,current_store_commission_cents:amount*5,
        recovered_fee_cents:0,platform_settlement_cents:amount*5,
        business_settlement_cents:amount*95,
        business_subaccount_code:"ACCT_synthetic01"
      }];
    } else if(url.pathname==="/preauthorization/initialize") {
      const body=JSON.parse(init.body);
      assert.equal(body.split.subaccounts[0].share, amount*95);
      assert.equal(body.metadata.expected_platform_gross_share_cents,amount*5);
      data={status:true,data:{reference:body.reference,authorization_url:"https://checkout.paystack.com/synthetic_checkout"}};
    } else {
      throw Error("Unexpected synthetic endpoint: "+url.pathname);
    }
    return {ok:true,status:200,text:async()=>JSON.stringify(data)};
  }
  return {fetchImpl,calls};
}
test("complete isolated R10 initialization validates Primary lookup, ledger allocation and 95/5 Paystack request",async()=>{
  const mock=mockFetch();
  const runtime=createLivePilotInitialization({env,fetchImpl:mock.fetchImpl,pricingResolver,callbackUrl});
  const response=res();
  await runtime.initialize(req(),response);
  assert.equal(response.statusCode,201,JSON.stringify(response.body));
  assert.equal(response.body.paymentState,"awaiting_authorization");
  assert.equal(response.body.authorizationUrl,"https://checkout.paystack.com/synthetic_checkout");
  assert.deepEqual(mock.calls.map(c=>c.path),[
    "/auth/v1/user","/rest/v1/storefront_orders","/rest/v1/businesses",
    "/rest/v1/rpc/storenest_payment_get_attempt_by_order",
    "/rest/v1/rpc/storenest_payment_create_attempt",
    "/preauthorization/initialize"
  ]);
  assert.deepEqual(getPaymentAccess(env),{mode:"live",allowed:false});
});
test("another merchant is denied before ledger mutation and provider call",async()=>{
  const mock=mockFetch({slug:"another-merchant"});
  const runtime=createLivePilotInitialization({env,fetchImpl:mock.fetchImpl,pricingResolver,callbackUrl});
  const response=res();
  await runtime.initialize(req(),response);
  assert.equal(response.statusCode,403);
  assert.deepEqual(mock.calls.map(c=>c.path),[
    "/auth/v1/user","/rest/v1/storefront_orders","/rest/v1/businesses"
  ]);
});
test("another customer is denied before ledger mutation and provider call",async()=>{
  const mock=mockFetch({accountId:"00000000-0000-4000-8000-000000000005"});
  const runtime=createLivePilotInitialization({env,fetchImpl:mock.fetchImpl,pricingResolver,callbackUrl});
  const response=res();
  await runtime.initialize(req(),response);
  assert.equal(response.statusCode,404);
  assert(!mock.calls.some(c=>c.path.startsWith("/rest/v1/rpc/")));
  assert(!mock.calls.some(c=>c.origin==="https://api.paystack.co"));
});
