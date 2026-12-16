"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {assertLivePilotOrder,ALLOWED_AMOUNTS}=require("../server/paystack/live-pilot-policy.cjs");
const businessId="11111111-1111-4111-8111-111111111111";
const customerId="22222222-2222-4222-8222-222222222222";
const orderId="33333333-3333-4333-8333-333333333333";
const base=()=>({
  env:{VERCEL_ENV:"production",PAYSTACK_PAYMENT_MODE:"live",PAYSTACK_LIVE_PILOT_ENABLED:"true",PAYSTACK_LIVE_PILOT_BUSINESS_ID:businessId},
  order:{id:orderId,business_id:businessId,customer_user_id:customerId,payment_method:"card",payment_status:"pending",status:"pending",subtotal_cents:1000},
  actor:{userId:customerId,role:"customer"}
});
test("pilot accepts only the allowlisted business, signed-in customer and R10/R20",()=>{
  assert.deepEqual(ALLOWED_AMOUNTS,[1000,2000]);
  for(const amount of ALLOWED_AMOUNTS){
    const input=base();input.order.subtotal_cents=amount;
    assert.deepEqual(assertLivePilotOrder(input),{businessId,amountCents:amount});
  }
});
test("pilot fails closed unless explicitly enabled on production",()=>{
  for(const change of [
    {PAYSTACK_LIVE_PILOT_ENABLED:"false"},{PAYSTACK_LIVE_PILOT_ENABLED:undefined},
    {VERCEL_ENV:"preview"},{PAYSTACK_PAYMENT_MODE:"test"},
    {PAYSTACK_LIVE_PILOT_BUSINESS_ID:"44444444-4444-4444-8444-444444444444"}
  ]){const x=base();Object.assign(x.env,change);assert.throws(()=>assertLivePilotOrder(x));}
});
test("pilot rejects wrong actor, order and amount, including accidental capture retry",()=>{
  const actions=[
    x=>x.actor.userId="44444444-4444-4444-8444-444444444444",
    x=>x.actor.role="business_owner",
    x=>x.order.business_id="44444444-4444-4444-8444-444444444444",
    x=>x.order.customer_user_id="44444444-4444-4444-8444-444444444444",
    x=>x.order.payment_method="cash",
    x=>x.order.payment_status="paid",
    x=>x.order.status="completed",
    x=>x.order.subtotal_cents=500,
    x=>x.order.subtotal_cents=2100,
    x=>x.order.subtotal_cents=1000.1,
    x=>x.order.id="invalid",
  ];
  for(const mutate of actions){const x=base();mutate(x);assert.throws(()=>assertLivePilotOrder(x));}
});
test("pilot eligibility cannot open the production payment gate",()=>{
 const {getPaymentAccess}=require("../server/paystack/mode.cjs");
 const x=base();assertLivePilotOrder(x);
 assert.deepEqual(getPaymentAccess(x.env),{mode:"live",allowed:false});
});
