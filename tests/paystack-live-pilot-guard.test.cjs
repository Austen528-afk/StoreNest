"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {assertDinosLivePilot}=require("../server/paystack/live-pilot-guard.cjs");
const business="00000000-0000-4000-8000-000000000001";
const customer="00000000-0000-4000-8000-000000000002";
const orderId="00000000-0000-4000-8000-000000000003";
const env={
  VERCEL_ENV:"production",VERCEL_GIT_COMMIT_REF:"main",
  PAYSTACK_PAYMENT_MODE:"live",PAYSTACK_TEST_MODE:"false",
  STORENEST_LIVE_PILOT_ENABLED:"true",STORENEST_LIVE_PILOT_BUSINESS_ID:business,
  STORENEST_LIVE_PILOT_CUSTOMER_USER_ID:customer,STORENEST_LIVE_PILOT_APPROVAL_REFERENCE:"example"
};
const order={id:orderId,business_id:business,businessSlug:"dinos",customer_user_id:customer,
  payment_method:"card",status:"new",payment_status:"unpaid",subtotal:"10.00",currency:"ZAR"};
test("only DINOS and named customer may pass preflight for R10 and R20",()=>{
  assert.deepEqual(assertDinosLivePilot({env,order,customerUserId:customer}),
    {orderId,businessId:business,amountCents:1000});
  assert.equal(assertDinosLivePilot({env,order:{...order,subtotal:"20.00"},customerUserId:customer}).amountCents,2000);
});
test("deny by default; reject other users, amounts, businesses and old orders",()=>{
  const examples=[
    {env:{...env,STORENEST_LIVE_PILOT_ENABLED:"false"}},
    {env:{...env,PAYSTACK_PAYMENT_MODE:"disabled"}},
    {env:{...env,VERCEL_ENV:"preview"}},
    {env:{...env,STORENEST_LIVE_PILOT_APPROVAL_REFERENCE:""}},
    {customerUserId:"00000000-0000-4000-8000-000000000004"},
    {order:{...order,businessSlug:"other"}},
    {order:{...order,subtotal:"30.00"}},
    {order:{...order,status:"completed"}},
    {order:{...order,payment_method:"cash"}},
  ];
  for(const change of examples){
    assert.throws(()=>assertDinosLivePilot({env,order,customerUserId:customer,...change}));
  }
});
test("passing preflight never enables live processing",()=>{
  assertDinosLivePilot({env,order,customerUserId:customer});
  assert.deepEqual(require("../server/paystack/mode.cjs").getPaymentAccess(env),{mode:"live",allowed:false});
});

test("payment initialization rejects pilot failures before creating an attempt or calling Paystack",async()=>{
  const {createPaymentHandlers}=require("../server/paystack/handlers.cjs");
  let attemptWrites=0,providerCalls=0,preflightCalls=0;
  const repository={
    authenticateUser:async()=>({id:customer,email:"example@test.invalid"}),
    getCustomerOrder:async()=>order,
    getCardAttemptByOrderId:async()=>{attemptWrites++;return null;},
    createCardPaymentAttempt:async()=>{attemptWrites++;throw Error("ledger must not be reached");}
  };
  const provider={initializePreauthorization:async()=>{providerCalls++;throw Error("provider must not be reached");}};
  const handlers=createPaymentHandlers({
    repository,provider,callbackUrl:"https://example.vercel.app/callback",
    initializePreflight:({order:loaded,customerUserId})=>{
      preflightCalls++;
      return assertDinosLivePilot({env:{...env,STORENEST_LIVE_PILOT_ENABLED:"false"},order:loaded,customerUserId});
    }
  });
  const req={method:"POST",headers:{
    origin:"https://example.vercel.app",host:"example.vercel.app",
    "content-type":"application/json",
    authorization:"Bearer synthetic_authentication_token_123"
  },body:{orderId}};
  const res={headers:{},statusCode:200,setHeader(k,v){this.headers[k]=v;},
    status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};
  await handlers.initialize(req,res);
  assert.equal(res.statusCode,403);
  assert.deepEqual(res.body,{error:"pilot_order_not_allowed"});
  assert.equal(preflightCalls,1);
  assert.equal(attemptWrites,0);
  assert.equal(providerCalls,0);
});
