"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createPaymentHandlers } = require("../server/paystack/handlers.cjs");
const { recordDinosReservation } = require("../server/paystack/live-reservation-ledger.cjs");
const { getPaymentAccess } = require("../server/paystack/mode.cjs");

const key = ["sk", "live", "synthetic_only"].join("_");
const customer = "00000000-0000-4000-8000-000000000002";
const business = "00000000-0000-4000-8000-000000000001";
const orderId = "00000000-0000-4000-8000-000000000003";
const reference = "sn-pre-synthetic123";
const env = {
  VERCEL_ENV:"production", VERCEL_GIT_COMMIT_REF:"main",
  PAYSTACK_PAYMENT_MODE:"live", PAYSTACK_TEST_MODE:"false",
  PAYSTACK_LIVE_SECRET_KEY:key,
  PAYSTACK_LIVE_PREAUTHORIZATION_APPROVAL_REFERENCE:"synthetic_approval",
  STORENEST_LIVE_PAYMENT_SUPABASE_URL:"https://cypbjzbagezdelmemuhb.supabase.co",
  STORENEST_LIVE_PAYMENT_SUPABASE_PUBLISHABLE_KEY:"sb_publishable_synthetic_value",
  STORENEST_LIVE_PAYMENT_SUPABASE_SERVICE_ROLE_KEY:"sb_secret_synthetic_value",
  STORENEST_LIVE_PILOT_ENABLED:"true",
  STORENEST_LIVE_PILOT_SUBACCOUNT_CODE:"ACCT_synthetic01",
  STORENEST_LIVE_PILOT_CUSTOMER_USER_ID:customer,
  STORENEST_LIVE_PILOT_BUSINESS_ID:business
};
const order = {
  id:orderId, business_id:business, businessSlug:"dinos",
  customer_user_id:customer, payment_method:"card", subtotal:"10.00"
};
const result = () => ({
  status(code){this.code=code;return this;},
  json(body){this.body=body;return this;},
  setHeader(){}
});
function signed(amount=1000) {
  const rawBody = Buffer.from(JSON.stringify({
    event:"preauthorization.reserve.success",
    data:{id:"evt_synthetic",reference,amount,currency:"ZAR",status:"reserved",
      expiry_date:"2026-12-13T12:00:00Z"}
  }));
  return {rawBody,legacySignature:crypto.createHmac("sha512",key).update(rawBody).digest("hex")};
}
function fixture() {
  let state="awaiting_authorization", writes=0;
  const repo={
    getCardAttemptByReference:async key=>key===reference ? {
      reference,orderId,paymentState:state,amountCents:1000,subaccountCode:"ACCT_synthetic01"
    }:null,
    getCustomerOrder:async (id,user)=>id===orderId && user===customer ? order:null,
    recordCardFundsReserved:async ({reference:ref,amountCents,eventId})=>{
      assert.equal(ref,reference);
      assert.equal(amountCents,1000);
      assert.equal(eventId,"reserve:evt_synthetic");
      assert.equal(state,"awaiting_authorization");
      writes++;state="funds_reserved";
    }
  };
  return {repo,getState:()=>state,getWrites:()=>writes};
}
test("same DINOS R10 attempt: callback verifies, signed webhook reserves once",async()=>{
  const f=fixture();
  const provider={verifyPreauthorization:async()=>({
    status:true,data:{reference,amount:1000,currency:"ZAR",status:"reserved"}
  })};
  const callback=createPaymentHandlers({repository:f.repo,provider});
  const res=result();
  await callback.callback({method:"GET",query:{reference}},res);
  assert.equal(res.code,200);
  assert.equal(res.body.orderId,orderId);
  assert.equal(res.body.paymentState,"authorization_verified_waiting_for_webhook");
  assert.equal(f.getState(),"awaiting_authorization");
  assert.equal(f.getWrites(),0);

  const first=await recordDinosReservation({env,repository:f.repo,...signed()});
  assert.equal(first.paymentState,"funds_reserved");
  assert.equal(f.getState(),"funds_reserved");
  const duplicate=await recordDinosReservation({env,repository:f.repo,...signed()});
  assert.equal(duplicate.duplicateOrStale,true);
  assert.equal(f.getWrites(),1);
  assert.deepEqual(getPaymentAccess(env),{mode:"live",allowed:false});
});
test("incorrect callback amount and tampered reservation cannot mutate ledger",async()=>{
  const f=fixture();
  const callback=createPaymentHandlers({repository:f.repo,provider:{
    verifyPreauthorization:async()=>({
      status:true,data:{reference,amount:2000,currency:"ZAR",status:"reserved"}
    })
  }});
  const res=result();
  await callback.callback({method:"GET",query:{reference}},res);
  assert.equal(res.code,409);
  assert.equal(f.getWrites(),0);
  await assert.rejects(recordDinosReservation({env,repository:f.repo,...signed(2000)}));
  assert.equal(f.getWrites(),0);
});
