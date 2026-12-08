"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {verifyDinosLiveSettlement}=require("../server/paystack/live-settlement.cjs");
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
  STORENEST_LIVE_PILOT_ENABLED:"true",
  STORENEST_LIVE_PILOT_BUSINESS_ID:business,STORENEST_LIVE_PILOT_OWNER_USER_ID:owner,
  STORENEST_LIVE_PILOT_SUBACCOUNT_CODE:subaccount,
  STORENEST_LIVE_PILOT_SUBACCOUNT_ID:"42"
};
function fixture({amount=1000,fees=25,businessSettlement=true,duplicate=false}={}){
  let writes=0;
  const calls=[];
  const grossPlatform=amount/20, grossBusiness=amount*19/20;
  const fetchImpl=async(input,opts={})=>{
    const url=new URL(input),path=url.pathname;
    calls.push({origin:url.origin,path,method:opts.method??"GET"});
    let data;
    if(path==="/rest/v1/storefront_orders"){
      data=[{id:orderId,business_id:business,customer_user_id:"00000000-0000-4000-8000-000000000006",
        status:"completed",payment_method:"card",subtotal:(amount/100).toFixed(2)}];
    }else if(path==="/rest/v1/businesses"){
      data=[{id:business,owner_id:owner,slug:"dinos"}];
    }else if(path==="/rest/v1/rpc/storenest_payment_get_attempt_by_order"){
      data=[{
        payment_attempt_id:"00000000-0000-4000-8000-000000000004",order_id:orderId,
        provider_reference:reference,payment_state:"payment_captured",settlement_state:"pending",
        provider_transaction_id:"2001",payment_amount_cents:amount,order_subtotal_cents:amount,
        customer_price_adjustment_cents:0,current_store_commission_cents:grossPlatform,
        recovered_fee_cents:0,expected_platform_share_cents:grossPlatform,
        expected_business_share_cents:grossBusiness,business_subaccount_code:subaccount,
        captured_at:"2026-12-08T08:00:00Z"
      }];
    }else if(path==="/transaction/verify/"+reference){
      data={status:true,data:{id:2001,reference,currency:"ZAR",amount,fees,status:"success",
        split:{type:"flat",subaccounts:[{subaccount,share:grossBusiness}]}}};
    }else if(path==="/subaccount/"+subaccount){
      data={status:true,data:{id:42,subaccount_code:subaccount}};
    }else if(path==="/settlement"){
      const isPlatform=url.searchParams.get("subaccount")==="none";
      data={status:true,meta:{pageCount:1},data:
        isPlatform||businessSettlement?[{id:isPlatform?101:202,status:"success",currency:"ZAR"}]:[]};
    }else if(path==="/settlement/101/transactions"||path==="/settlement/202/transactions"){
      data={status:true,meta:{pageCount:1},data:[{id:2001,reference,status:"success",currency:"ZAR",amount}]};
    }else if(path==="/rest/v1/rpc/storenest_payment_record_settlement_confirmation"){
      writes++;
      const body=JSON.parse(opts.body);
      assert.equal(body.p_platform_gross_share_cents,grossPlatform);
      assert.equal(body.p_business_gross_share_cents,grossBusiness);
      assert.equal(body.p_reported_processor_fee_cents,fees);
      assert.equal(body.p_platform_net_settlement_cents,grossPlatform-fees);
      assert.equal(body.p_business_net_settlement_cents,grossBusiness);
      data=[{duplicate}];
    }else throw Error("Unexpected request: "+url);
    assert(["https://api.paystack.co","https://cypbjzbagezdelmemuhb.supabase.co"].includes(url.origin));
    return {ok:true,status:200,text:async()=>JSON.stringify(data)};
  };
  return {fetchImpl,calls,getWrites:()=>writes};
}
for(const amount of [1000,2000]){
  test("default DINOS R"+amount/100+" settlement reads Paystack evidence and records exactly once",async()=>{
    const f=fixture({amount,fees:25});
    const result=await verifyDinosLiveSettlement({
      env,orderId,fetchImpl:f.fetchImpl,now:Date.UTC(2026,11,8,10)
    });
    assert.equal(result.settlementState,"confirmed");
    assert.equal(f.getWrites(),1);
    assert(f.calls.filter(c=>c.origin==="https://api.paystack.co")
      .every(c=>c.method==="GET"));
    assert.deepEqual(getPaymentAccess(env),{mode:"live",allowed:false});
  });
}
test("missing DINOS provider settlement does not write confirmation",async()=>{
  const f=fixture({businessSettlement:false});
  await assert.rejects(verifyDinosLiveSettlement({
    env,orderId,fetchImpl:f.fetchImpl,now:Date.UTC(2026,11,8,10)
  }),/business_settlement_not_confirmed/);
  assert.equal(f.getWrites(),0);
});
test("existing atomic confirmation RPC reports duplicate without new settlement method",async()=>{
  const f=fixture({duplicate:true});
  const result=await verifyDinosLiveSettlement({
    env,orderId,fetchImpl:f.fetchImpl,now:Date.UTC(2026,11,8,10)
  });
  assert.equal(result.duplicate,true);
  assert.equal(f.getWrites(),1);
});
