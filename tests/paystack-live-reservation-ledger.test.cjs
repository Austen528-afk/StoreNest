"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const {recordDinosReservation}=require("../server/paystack/live-reservation-ledger.cjs");
const {getPaymentAccess}=require("../server/paystack/mode.cjs");

const key=["sk","live","synthetic_only"].join("_");
const customer="00000000-0000-4000-8000-000000000002";
const business="00000000-0000-4000-8000-000000000001";
const orderId="00000000-0000-4000-8000-000000000003";
const ref="sn-pre-synthetic123";
const env={
  VERCEL_ENV:"production",VERCEL_GIT_COMMIT_REF:"main",
  PAYSTACK_PAYMENT_MODE:"live",PAYSTACK_TEST_MODE:"false",
  PAYSTACK_LIVE_SECRET_KEY:key,
  PAYSTACK_LIVE_PREAUTHORIZATION_APPROVAL_REFERENCE:"synthetic_approval",
  STORENEST_LIVE_PAYMENT_SUPABASE_URL:"https://cypbjzbagezdelmemuhb.supabase.co",
  STORENEST_LIVE_PAYMENT_SUPABASE_PUBLISHABLE_KEY:"sb_publishable_synthetic_value",
  STORENEST_LIVE_PAYMENT_SUPABASE_SERVICE_ROLE_KEY:"sb_secret_synthetic_value",
  STORENEST_LIVE_PILOT_ENABLED:"true",STORENEST_LIVE_PILOT_SUBACCOUNT_CODE:"ACCT_synthetic01",
  STORENEST_LIVE_PILOT_BUSINESS_ID:business,
  STORENEST_LIVE_PILOT_CUSTOMER_USER_ID:customer
};
const order={id:orderId,business_id:business,businessSlug:"dinos",customer_user_id:customer,
  payment_method:"card",subtotal:"10.00"};
function signed(data={}) {
  const rawBody=Buffer.from(JSON.stringify({event:"preauthorization.reserve.success",data:{
    id:"evt_synthetic",reference:ref,amount:1000,currency:"ZAR",status:"reserved",
    expiry_date:"2026-12-13T12:00:00Z",...data
  }}));
  return {rawBody,legacySignature:crypto.createHmac("sha512",key).update(rawBody).digest("hex")};
}
test("DINOS R10 signed reservation calls existing ledger once and duplicate is stale",async()=>{
  let state="awaiting_authorization",writes=0;
  const repository={
    getCardAttemptByReference:async()=>({reference:ref,orderId,paymentState:state,
      amountCents:1000,subaccountCode:"ACCT_synthetic01"}),
    getCustomerOrder:async(id,user)=>{assert.equal(id,orderId);assert.equal(user,customer);return order;},
    recordCardFundsReserved:async item=>{
      assert.equal(item.reference,ref);assert.equal(item.eventId,"reserve:evt_synthetic");
      assert.equal(item.amountCents,1000);writes++;state="funds_reserved";
    }
  };
  const first=await recordDinosReservation({env,repository,...signed()});
  const second=await recordDinosReservation({env,repository,...signed()});
  assert.equal(first.paymentState,"funds_reserved");
  assert.equal(second.duplicateOrStale,true);
  assert.equal(writes,1);
  assert.deepEqual(getPaymentAccess(env),{mode:"live",allowed:false});
});
test("tampered amount and non-DINOS merchant never call ledger",async()=>{
  let writes=0;
  const repository={
    getCardAttemptByReference:async()=>({reference:ref,orderId,paymentState:"awaiting_authorization",
      amountCents:1000,subaccountCode:"ACCT_synthetic01"}),
    getCustomerOrder:async()=>({...order,businessSlug:"another"}),
    recordCardFundsReserved:async()=>{writes++;}
  };
  await assert.rejects(recordDinosReservation({env,repository,...signed()}));
  repository.getCustomerOrder=async()=>order;
  await assert.rejects(recordDinosReservation({env,repository,...signed({amount:2000})}));
  await assert.rejects(recordDinosReservation({env,repository,rawBody:signed().rawBody,legacySignature:"0".repeat(128)}));
  assert.equal(writes,0);
});
