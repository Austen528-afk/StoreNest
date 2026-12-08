"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {reconcileCapturedSettlement,SettlementEvidenceError}=require("../server/paystack/reconciliation.cjs");
const {getPaymentAccess}=require("../server/paystack/mode.cjs");

const id="00000000-0000-4000-8000-000000000004";
const reference="sn-pre-abcdefghijklmnopqrstuv";
const subaccount="ACCT_synthetic01";
const attempt=Object.freeze({
  paymentAttemptId:id,orderId:"00000000-0000-4000-8000-000000000003",
  paymentState:"payment_captured",settlementState:"pending",
  reference,providerTransactionId:"2001",amountCents:1000,
  platformShareCents:50,businessShareCents:950,
  subaccountCode:subaccount,capturedAt:"2026-12-08T08:00:00Z"
});
const env={PAYSTACK_PAYMENT_MODE:"live",VERCEL_ENV:"production"};
function fixture({fees=0,businessShare=950,businessFound=true,platformFound=true}={}){
  let writes=0;
  const provider={
    verifyTransaction:async()=>({status:true,data:{
      id:2001,reference,currency:"ZAR",amount:1000,fees,status:"success",
      split:{type:"flat",subaccounts:[{subaccount,share:businessShare}]}
    }}),
    fetchSubaccount:async()=>({status:true,data:{id:42,subaccount_code:subaccount}}),
    listSettlements:async ({subaccountId})=>({
      status:true,meta:{pageCount:1},
      data:(subaccountId==="none"?platformFound:businessFound)
        ? [{id:subaccountId==="none"?101:202,status:"success",currency:"ZAR"}]:[]
    }),
    listSettlementTransactions:async ({settlementId})=>({
      status:true,meta:{pageCount:1},data:[{
        id:2001,reference,currency:"ZAR",status:"success",amount:1000,settlement_id:settlementId
      }]
    })
  };
  const repository={recordSettlementConfirmation:async evidence=>{
    writes++;
    assert.equal(evidence.captureAmountCents,1000);
    assert.equal(evidence.platformGrossShareCents,50);
    assert.equal(evidence.businessGrossShareCents,950);
    assert.equal(evidence.businessSubaccountCode,subaccount);
    assert.notEqual(evidence.platformSettlementId,evidence.businessSettlementId);
    return {duplicate:false};
  }};
  return {provider,repository,getWrites:()=>writes};
}
test("DINOS R10 95/5 gross settlement reconciles with independent evidence",async()=>{
  const f=fixture({fees:25});
  const result=await reconcileCapturedSettlement({
    attempt,provider:f.provider,repository:f.repository,now:Date.UTC(2026,11,8,10)
  });
  assert.equal(result.settlementState,"confirmed");
  assert.equal(f.getWrites(),1);
  assert.deepEqual(getPaymentAccess(env),{mode:"live",allowed:false});
});
test("wrong 95/5 split fails without writing a settlement",async()=>{
  const f=fixture({businessShare:900});
  await assert.rejects(reconcileCapturedSettlement({
    attempt,provider:f.provider,repository:f.repository,now:Date.UTC(2026,11,8,10)
  }),e=>e instanceof SettlementEvidenceError&&e.code==="provider_split_does_not_match_ledger");
  assert.equal(f.getWrites(),0);
});
test("missing DINOS settlement evidence fails without recording confirmation",async()=>{
  const f=fixture({businessFound:false});
  await assert.rejects(reconcileCapturedSettlement({
    attempt,provider:f.provider,repository:f.repository,now:Date.UTC(2026,11,8,10)
  }),e=>e instanceof SettlementEvidenceError&&e.code==="business_settlement_not_confirmed");
  assert.equal(f.getWrites(),0);
});
test("R10 provider fee above StoreNest 50-cent gross share is not falsely confirmed",async()=>{
  const f=fixture({fees:100});
  await assert.rejects(reconcileCapturedSettlement({
    attempt,provider:f.provider,repository:f.repository,now:Date.UTC(2026,11,8,10)
  }),e=>e instanceof SettlementEvidenceError&&e.code==="provider_processing_fee_invalid");
  assert.equal(f.getWrites(),0);
});

test("matching reference with incorrect settled amount fails closed",async()=>{
  const f=fixture();
  f.provider.listSettlementTransactions=async ({settlementId})=>({
    status:true,meta:{pageCount:1},data:[{id:2001,reference,currency:"ZAR",status:"success",
      amount:settlementId==="202"?900:1000}]
  });
  await assert.rejects(reconcileCapturedSettlement({
    attempt,provider:f.provider,repository:f.repository,now:Date.UTC(2026,11,8,10)
  }),e=>e instanceof SettlementEvidenceError&&e.code==="provider_settlement_amount_mismatch");
  assert.equal(f.getWrites(),0);
});

test("duplicated successful settlement record is ambiguous and never confirmed",async()=>{
  const f=fixture();
  f.provider.listSettlementTransactions=async()=>({status:true,meta:{pageCount:1},
    data:[{id:2001,reference,currency:"ZAR",status:"success",amount:1000},
          {id:2001,reference,currency:"ZAR",status:"success",amount:1000}]
  });
  await assert.rejects(reconcileCapturedSettlement({
    attempt,provider:f.provider,repository:f.repository,now:Date.UTC(2026,11,8,10)
  }),e=>e instanceof SettlementEvidenceError&&e.code==="platform_settlement_ambiguous");
  assert.equal(f.getWrites(),0);
});

test("settlement with correct reference and amount but another transaction ID is rejected",async()=>{
  const f=fixture();
  f.provider.listSettlementTransactions=async ({settlementId})=>({
    status:true,meta:{pageCount:1},data:[{
      id:settlementId==="202"?9999:2001,reference,currency:"ZAR",
      status:"success",amount:1000
    }]
  });
  await assert.rejects(reconcileCapturedSettlement({
    attempt,provider:f.provider,repository:f.repository,now:Date.UTC(2026,11,8,10)
  }),e=>e instanceof SettlementEvidenceError&&e.code==="provider_settlement_transaction_mismatch");
  assert.equal(f.getWrites(),0);
});

test("settlement with correct reference and amount but another transaction ID is rejected",async()=>{
  const f=fixture();
  f.provider.listSettlementTransactions=async ({settlementId})=>({
    status:true,meta:{pageCount:1},data:[{
      id:settlementId==="202"?9999:2001,reference,currency:"ZAR",
      status:"success",amount:1000
    }]
  });
  await assert.rejects(reconcileCapturedSettlement({
    attempt,provider:f.provider,repository:f.repository,now:Date.UTC(2026,11,8,10)
  }),e=>e instanceof SettlementEvidenceError&&e.code==="provider_settlement_transaction_mismatch");
  assert.equal(f.getWrites(),0);
});
