"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {verifyDinosLiveSettlement}=require("../server/paystack/live-settlement.cjs");
const {SettlementEvidenceError}=require("../server/paystack/reconciliation.cjs");
const {getPaymentAccess}=require("../server/paystack/mode.cjs");

const owner="00000000-0000-4000-8000-000000000002";
const business="00000000-0000-4000-8000-000000000001";
const orderId="00000000-0000-4000-8000-000000000003";
const reference="sn-pre-abcdefghijklmnopqrstuv";
const subaccount="ACCT_synthetic01";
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
  STORENEST_LIVE_PILOT_SUBACCOUNT_CODE:subaccount
};
function fixture({amount=1000,fees=25,adjustment=0,commission,ownerId=owner,missingDinos=false}={}){
  let recorded=0;
  const platform=amount/20, merchant=amount-platform;
  const attempt={
    paymentAttemptId:"00000000-0000-4000-8000-000000000004",orderId,reference,
    paymentState:"payment_captured",settlementState:"pending",
    providerTransactionId:"2001",amountCents:amount,orderSubtotalCents:amount,
    customerPriceAdjustmentCents:adjustment,currentCommissionCents:commission??platform,
    recoveredFeeCents:0,platformShareCents:platform,businessShareCents:merchant,
    subaccountCode:subaccount,capturedAt:"2026-12-08T08:00:00Z"
  };
  const repository={
    getBusinessOrder:async()=>({
      id:orderId,business_id:business,businessSlug:missingDinos?"other":"dinos",
      businessOwnerUserId:ownerId,status:"completed",payment_method:"card",
      subtotal:(amount/100).toFixed(2)
    }),
    getCardAttemptByOrderId:async()=>attempt,
    recordSettlementConfirmation:async evidence=>{
      recorded++;
      assert.equal(evidence.platformGrossShareCents,platform);
      assert.equal(evidence.businessGrossShareCents,merchant);
      assert.equal(evidence.reportedProcessorFeeCents,fees);
      assert.equal(evidence.platformNetSettlementCents,platform-fees);
      assert.equal(evidence.businessNetSettlementCents,merchant);
      return {duplicate:false};
    }
  };
  const provider={
    verifyTransaction:async()=>({status:true,data:{
      id:2001,reference,amount,currency:"ZAR",status:"success",fees,
      split:{type:"flat",subaccounts:[{subaccount,share:merchant}]}
    }}),
    fetchSubaccount:async()=>({status:true,data:{id:42,subaccount_code:subaccount}}),
    listSettlements:async ({subaccountId})=>({status:true,meta:{pageCount:1},
      data:[{id:subaccountId==="none"?101:202,status:"success",currency:"ZAR"}]}),
    listSettlementTransactions:async()=>({status:true,meta:{pageCount:1},
      data:[{id:2001,reference,status:"success",currency:"ZAR",amount}]})
  };
  return {repository,provider,getRecorded:()=>recorded};
}
for(const [amount,fee] of [[1000,25],[2000,35]]) {
  test("DINOS R"+amount/100+" gross 95/5 settlement keeps processor fee separate",async()=>{
    const f=fixture({amount,fees:fee});
    const result=await verifyDinosLiveSettlement({
      env,orderId,repository:f.repository,provider:f.provider,now:Date.UTC(2026,11,8,10)
    });
    assert.equal(result.settlementState,"confirmed");
    assert.equal(f.getRecorded(),1);
    assert.deepEqual(getPaymentAccess(env),{mode:"live",allowed:false});
  });
}
test("unapproved customer fee adjustment fails before provider access or ledger write",async()=>{
  const f=fixture({adjustment:50});
  f.provider.verifyTransaction=async()=>{throw Error("should not reach provider");};
  await assert.rejects(verifyDinosLiveSettlement({
    env,orderId,repository:f.repository,provider:f.provider
  }),/allocation or price adjustment mismatch/);
  assert.equal(f.getRecorded(),0);
});
test("wrong owner or business fails before settlement request",async()=>{
  const f=fixture({missingDinos:true});
  f.provider.verifyTransaction=async()=>{throw Error("should not reach provider");};
  await assert.rejects(verifyDinosLiveSettlement({
    env,orderId,repository:f.repository,provider:f.provider
  }),/outside the DINOS settlement pilot/);
  assert.equal(f.getRecorded(),0);
});
test("Paystack fee larger than StoreNest commission cannot falsely confirm settlement",async()=>{
  const f=fixture({fees:100});
  await assert.rejects(verifyDinosLiveSettlement({
    env,orderId,repository:f.repository,provider:f.provider,now:Date.UTC(2026,11,8,10)
  }),e=>e instanceof SettlementEvidenceError&&e.code==="provider_processing_fee_invalid");
  assert.equal(f.getRecorded(),0);
});
