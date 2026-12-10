"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createDinosLiveCaptureProvider}=require("../server/paystack/live-capture-provider.cjs");
const {getPaymentAccess}=require("../server/paystack/mode.cjs");
const ref="sn-pre-abcdefghijklmnopqrstuv";
const env={
  VERCEL_ENV:"production",VERCEL_GIT_COMMIT_REF:"main",
  PAYSTACK_PAYMENT_MODE:"live",PAYSTACK_TEST_MODE:"false",
  PAYSTACK_LIVE_SECRET_KEY:["sk","live","synthetic_only"].join("_"),
  PAYSTACK_LIVE_PREAUTHORIZATION_APPROVAL_REFERENCE:"synthetic_approval",
  STORENEST_LIVE_PAYMENT_SUPABASE_URL:"https://cypbjzbagezdelmemuhb.supabase.co",
  STORENEST_LIVE_PAYMENT_SUPABASE_PUBLISHABLE_KEY:"sb_publishable_synthetic_value",
  STORENEST_LIVE_PAYMENT_SUPABASE_SERVICE_ROLE_KEY:"sb_secret_synthetic_value",
  STORENEST_LIVE_PILOT_ENABLED:"true"
};
test("R10 claim uses only the capture endpoint with exact reference and amount",async()=>{
  const calls=[];
  const provider=createDinosLiveCaptureProvider({env,fetchImpl:async(url,opts)=>{
    calls.push({url,method:opts.method,redirect:opts.redirect,body:JSON.parse(opts.body)});
    return {ok:true,text:async()=>JSON.stringify({
      status:true,data:{reference:ref,amount:1000,currency:"ZAR",status:"ongoing"}
    })};
  }});
  assert.deepEqual(Object.keys(provider),["capturePreauthorization"]);
  const result=await provider.capturePreauthorization({reference:ref,amountCents:1000});
  assert.equal(result.data.status,"ongoing");
  assert.deepEqual(calls,[{
    url:"https://api.paystack.co/preauthorization/capture",method:"POST",
    redirect:"error",body:{reference:ref,amount:1000,currency:"ZAR"}
  }]);
  assert.deepEqual(getPaymentAccess(env),{mode:"live",allowed:false});
});
test("out-of-pilot requests fail before contacting Paystack",async()=>{
  let requests=0;
  const provider=createDinosLiveCaptureProvider({env,fetchImpl:async()=>{
    requests++;throw Error("Must not make provider request");
  }});
  for (const input of [
    {reference:"not-a-pilot-reference",amountCents:1000},
    {reference:ref,amountCents:3000},
    {reference:ref,amountCents:1000.5},
    {reference:ref,amountCents:-1000}
  ]) await assert.rejects(provider.capturePreauthorization(input));
  assert.equal(requests,0);
  assert.throws(()=>createDinosLiveCaptureProvider({env:{...env,STORENEST_LIVE_PILOT_ENABLED:"false"}}));
});
test("incorrect Paystack reference or amount does not claim capture succeeded",async()=>{
  const provider=createDinosLiveCaptureProvider({env,fetchImpl:async()=>({
    ok:true,text:async()=>JSON.stringify({
      status:true,data:{reference:"sn-pre-differentreferenceabc",amount:1000,currency:"ZAR",status:"captured"}
    })
  })});
  await assert.rejects(provider.capturePreauthorization({reference:ref,amountCents:1000}),/Unverified/);
});
