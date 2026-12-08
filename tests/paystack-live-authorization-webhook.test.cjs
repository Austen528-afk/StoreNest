"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const {createPaymentHandlers}=require("../server/paystack/handlers.cjs");

const reference="sn-pre-synthetic123";
const orderId="00000000-0000-4000-8000-000000000003";
const attempt={reference,orderId,amountCents:1000,paymentState:"awaiting_authorization"};
const key=["sk","live","synthetic_only"].join("_");
const result=()=>({setHeader(){},status(n){this.code=n;return this;},json(v){this.body=v;return this;}});
const handlers=(repository,provider)=>createPaymentHandlers({repository,provider,apiSecret:key});
const payload=(amount=1000)=>Buffer.from(JSON.stringify({event:"preauthorization.reserve.success",data:{
  id:"evt_synthetic_1",reference,amount,currency:"ZAR",status:"reserved",
  expiry_date:"2026-12-13T12:00:00Z"
}}));
const req=(rawBody,signature)=>({method:"POST",headers:{"x-paystack-signature":signature},rawBody});

test("callback verifies reference and R10 amount without updating payment state",async()=>{
  let writes=0;
  const repo={getCardAttemptByReference:async()=>attempt,recordCardFundsReserved:async()=>{writes++;}};
  const provider={verifyPreauthorization:async()=>({status:true,data:{reference,amount:1000,currency:"ZAR",status:"reserved"}})};
  const res=result();
  await handlers(repo,provider).callback({method:"GET",query:{reference}},res);
  assert.equal(res.code,200);
  assert.equal(res.body.paymentState,"authorization_verified_waiting_for_webhook");
  assert.equal(writes,0);
});

test("signed R10 reserve webhook writes once; duplicate becomes stale",async()=>{
  let state="awaiting_authorization",writes=0;
  const repo={
    getCardAttemptByReference:async()=>({...attempt,paymentState:state}),
    recordCardFundsReserved:async input=>{
      assert.equal(input.reference,reference);
      assert.equal(input.amountCents,1000);
      assert.equal(input.currency,"ZAR");
      writes++;state="funds_reserved";
    }
  };
  const rawBody=payload();
  const signature=crypto.createHmac("sha512",key).update(rawBody).digest("hex");
  const h=handlers(repo);
  const first=result(),second=result();
  await h.webhook(req(rawBody,signature),first);
  await h.webhook(req(rawBody,signature),second);
  assert.equal(first.code,200);
  assert.equal(first.body.paymentState,"funds_reserved");
  assert.equal(second.code,200);
  assert.equal(second.body.duplicateOrStale,true);
  assert.equal(writes,1);
});

test("incorrect signature or amount never updates the R10 attempt",async()=>{
  let writes=0;
  const repo={getCardAttemptByReference:async()=>attempt,
    recordCardFundsReserved:async()=>{writes++;}};
  const h=handlers(repo);
  const rawBody=payload();
  const bad=result();
  await h.webhook(req(rawBody,"0".repeat(128)),bad);
  assert.equal(bad.code,401);
  const wrongAmount=payload(2000);
  const sig=crypto.createHmac("sha512",key).update(wrongAmount).digest("hex");
  const mismatch=result();
  await h.webhook(req(wrongAmount,sig),mismatch);
  assert.equal(mismatch.code,422);
  assert.equal(writes,0);
});
