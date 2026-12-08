"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const {verifyDinosReservation}=require("../server/paystack/live-reservation.cjs");
const {getPaymentAccess}=require("../server/paystack/mode.cjs");

const key=["sk","live","synthetic_only"].join("_");
const env={
  VERCEL_ENV:"production",VERCEL_GIT_COMMIT_REF:"main",
  PAYSTACK_PAYMENT_MODE:"live",PAYSTACK_TEST_MODE:"false",
  PAYSTACK_LIVE_SECRET_KEY:key,
  PAYSTACK_LIVE_PREAUTHORIZATION_APPROVAL_REFERENCE:"synthetic_approval",
  STORENEST_LIVE_PAYMENT_SUPABASE_URL:"https://cypbjzbagezdelmemuhb.supabase.co",
  STORENEST_LIVE_PAYMENT_SUPABASE_PUBLISHABLE_KEY:"sb_publishable_synthetic_value",
  STORENEST_LIVE_PAYMENT_SUPABASE_SERVICE_ROLE_KEY:"sb_secret_synthetic_value",
  STORENEST_LIVE_PILOT_ENABLED:"true",
  STORENEST_LIVE_PILOT_SUBACCOUNT_CODE:"ACCT_synthetic01"
};
const attempt={
  orderId:"00000000-0000-4000-8000-000000000003",
  reference:"sn-pre-synthetic123",paymentState:"awaiting_authorization",
  amountCents:1000,subaccountCode:"ACCT_synthetic01"
};
function signed(data={}) {
  const rawBody=Buffer.from(JSON.stringify({
    event:"preauthorization.reserve.success",
    data:{
      id:"evt_synthetic_1",reference:attempt.reference,amount:1000,
      currency:"ZAR",status:"reserved",expiry_date:"2026-12-13T12:00:00Z",
      ...data
    }
  }));
  return {rawBody,legacySignature:crypto.createHmac("sha512",key).update(rawBody).digest("hex")};
}
test("signed DINOS R10 event validates without modifying an attempt",()=>{
  const original={...attempt};
  const result=verifyDinosReservation({env,attempt,...signed()});
  assert.equal(result.accepted,true);
  assert.equal(result.amountCents,1000);
  assert.equal(result.reference,attempt.reference);
  assert.equal(result.eventId,"reserve:evt_synthetic_1");
  assert.deepEqual(attempt,original);
  assert.deepEqual(getPaymentAccess(env),{mode:"live",allowed:false});
});
test("duplicate event is rejected as stale",()=>{
  const result=verifyDinosReservation({env,attempt:{...attempt,paymentState:"funds_reserved"},...signed()});
  assert.deepEqual(result,{accepted:false,duplicateOrStale:true});
});
test("signature, amount, reference, and merchant mismatch fail closed",()=>{
  const evidence=signed();
  assert.throws(()=>verifyDinosReservation({env,attempt,rawBody:evidence.rawBody,legacySignature:"0".repeat(128)}));
  assert.throws(()=>verifyDinosReservation({env,attempt,...signed({amount:2000})}));
  assert.throws(()=>verifyDinosReservation({env,attempt,...signed({reference:"other-reference"})}));
  assert.throws(()=>verifyDinosReservation({env,attempt:{...attempt,subaccountCode:"ACCT_another"},...signed()}));
  assert.throws(()=>verifyDinosReservation({env:{...env,STORENEST_LIVE_PILOT_ENABLED:"false"},attempt,...signed()}));
});
