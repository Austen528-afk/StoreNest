"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createDinosLiveCapture}=require("../server/paystack/live-capture.cjs");
const {getPaymentAccess}=require("../server/paystack/mode.cjs");
const business="00000000-0000-4000-8000-000000000001";
const owner="00000000-0000-4000-8000-000000000002";
const orderId="00000000-0000-4000-8000-000000000003";
const env={
  VERCEL_ENV:"production",VERCEL_GIT_COMMIT_REF:"main",
  PAYSTACK_PAYMENT_MODE:"live",PAYSTACK_TEST_MODE:"false",
  PAYSTACK_LIVE_SECRET_KEY:["sk","live","synthetic_only"].join("_"),
  PAYSTACK_LIVE_PREAUTHORIZATION_APPROVAL_REFERENCE:"synthetic_approval",
  STORENEST_LIVE_PAYMENT_SUPABASE_URL:"https://cypbjzbagezdelmemuhb.supabase.co",
  STORENEST_LIVE_PAYMENT_SUPABASE_PUBLISHABLE_KEY:"sb_publishable_synthetic_value",
  STORENEST_LIVE_PAYMENT_SUPABASE_SERVICE_ROLE_KEY:"sb_secret_synthetic_value",
  STORENEST_LIVE_PILOT_ENABLED:"true",STORENEST_LIVE_PILOT_BUSINESS_ID:business,
  STORENEST_LIVE_PILOT_OWNER_USER_ID:owner,
  STORENEST_LIVE_PILOT_SUBACCOUNT_CODE:"ACCT_synthetic01"
};
const order={id:orderId,business_id:business,businessSlug:"dinos",businessOwnerUserId:owner,
  status:"completed",payment_method:"card",subtotal:"10.00"};
const attempt={orderId,reference:"sn-pre-synthetic123",amountCents:1000,paymentState:"funds_reserved",
  subaccountCode:"ACCT_synthetic01",captureAttemptId:null};
function request(){return {method:"POST",headers:{
  host:"storenest-eight.vercel.app",origin:"https://storenest-eight.vercel.app",
  "content-type":"application/json",authorization:"Bearer synthetic_owner_token_for_testing_123"
},body:{orderId}};}
function response(){return {setHeader(){},status(code){this.statusCode=code;return this;},
  json(body){this.body=body;return this;}};}
test("DINOS capture reuses atomic PIN claim and never captures a second time",async()=>{
  let captured=0,claimed=0,state="funds_reserved",pinConsumed=true;
  const repository={
    authenticateUser:async()=>({id:owner,email:"owner@example.invalid"}),
    getBusinessOrder:async()=>order,
    getCardAttemptByOrderId:async()=>({...attempt,paymentState:state}),
    claimCaptureForCompletedCollection:async()=>{
      claimed++;
      if(!pinConsumed||state!=="funds_reserved")return {decision:"not_eligible"};
      state="capture_requested";
      return {decision:"claimed",captureAttemptId:"00000000-0000-4000-8000-000000000004",
        paymentAttemptId:"00000000-0000-4000-8000-000000000005",
        reference:attempt.reference,amountCents:1000,
        authorizationExpiresAt:"2030-01-01T00:00:00Z"};
    },
    recordCaptureProviderResponse:async()=>{},
    recordCaptureTransportUncertainty:async()=>{}
  };
  const provider={capturePreauthorization:async ({reference,amountCents})=>{
    assert.equal(reference,attempt.reference);assert.equal(amountCents,1000);
    captured++;return {data:{status:"ongoing"}};
  }};
  const runtime=createDinosLiveCapture({env,repository,provider,now:()=>Date.UTC(2026,11,8)});
  assert.deepEqual(Object.keys(runtime),["capture"]);
  const first=response();
  await runtime.capture(request(),first);
  assert.equal(first.statusCode,202,JSON.stringify(first.body));
  assert.equal(captured,1);
  const second=response();
  await runtime.capture(request(),second);
  assert.equal(second.statusCode,403);
  assert.equal(captured,1);
  assert.equal(claimed,1);
  assert.deepEqual(getPaymentAccess(env),{mode:"live",allowed:false});
});
test("without PIN completion the atomic claim denies capture",async()=>{
  let calls=0;
  const repository={
    authenticateUser:async()=>({id:owner,email:"owner@example.invalid"}),
    getBusinessOrder:async()=>order,
    getCardAttemptByOrderId:async()=>attempt,
    claimCaptureForCompletedCollection:async()=>({decision:"pin_not_verified"}),
    recordCaptureProviderResponse:async()=>{},
    recordCaptureTransportUncertainty:async()=>{}
  };
  const provider={capturePreauthorization:async()=>{calls++;throw Error("must not capture");}};
  const runtime=createDinosLiveCapture({env,repository,provider});
  const res=response();
  await runtime.capture(request(),res);
  assert.equal(res.statusCode,409);
  assert.equal(res.body.requested,false);
  assert.equal(calls,0);
});
test("another owner, another merchant, or disabled pilot cannot reach capture claim",async()=>{
  let claims=0,providerCalls=0;
  let orderOverride={...order,businessSlug:"another"};
  const repository={
    authenticateUser:async()=>({id:owner,email:"owner@example.invalid"}),
    getBusinessOrder:async()=>orderOverride,
    getCardAttemptByOrderId:async()=>attempt,
    claimCaptureForCompletedCollection:async()=>{claims++;return {decision:"not_eligible"};},
    recordCaptureProviderResponse:async()=>{},
    recordCaptureTransportUncertainty:async()=>{}
  };
  const provider={capturePreauthorization:async()=>{providerCalls++;}};
  const runtime=createDinosLiveCapture({env,repository,provider});
  const res=response();
  await runtime.capture(request(),res);
  assert.equal(res.statusCode,403);
  assert.equal(claims,0);assert.equal(providerCalls,0);
  assert.throws(()=>createDinosLiveCapture({env:{...env,STORENEST_LIVE_PILOT_ENABLED:"false"},repository,provider}));
});
