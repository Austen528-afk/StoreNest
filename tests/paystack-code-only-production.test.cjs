"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createPaystackRouter } = require("../server/paystack/router.cjs");
const { resolveStorefrontConfig } = require("../server/paystack/storefront-config.cjs");
const { getPaymentAccess } = require("../server/paystack/mode.cjs");
const ownerSource = fs.readFileSync(path.join(__dirname, "..", "business-owner.html"), "utf8");
const storefrontSource = fs.readFileSync(path.join(__dirname, "..", "storefront.html"), "utf8");

function mockRes() {
  return {
    statusCode:200,
    headers:{},
    setHeader(key,value){this.headers[key]=value;},
    status(value){this.statusCode=value;return this;},
    json(value){this.body=value;return this;}
  };
}
test("production config remains disabled without Paystack tables or credentials", async () => {
  const env={VERCEL_ENV:"production",VERCEL_GIT_COMMIT_REF:"main"};
  const config=resolveStorefrontConfig(env);
  assert.equal(config.environment,"production");
  assert.equal(config.paystackEnabled,false);
  assert.equal(config.url,"https://cypbjzbagezdelmemuhb.supabase.co");
  assert.equal(getPaymentAccess(env).allowed,false);
  let dispatched=0;
  const operations=["initialize","callback","webhook","capture","release","status","reconcile"];
  const router=createPaystackRouter({
    env,
    handlers:Object.fromEntries(operations.map(op=>[op,()=>{dispatched++;throw Error("unexpected payment operation");}]))
  });
  for(const operation of operations) {
    const res=mockRes();
    await router({query:{operation},method:["callback","status"].includes(operation)?"GET":"POST",headers:{}},res);
    assert.equal(res.statusCode,503,operation);
    assert.equal(res.body.error,"paystack_payments_disabled",operation);
  }
  assert.equal(dispatched,0);
  const authRes=mockRes();
  await createPaystackRouter({env})({query:{operation:"storefront-config"},method:"GET",headers:{}},authRes);
  assert.equal(authRes.statusCode,200);
  assert.equal(authRes.body.paystackEnabled,false);
});

function renderOwnerOrders(captureEnabled,rows){
  const controls=new Map();
  const get=id=>{
    if(!controls.has(id))controls.set(id,{hidden:false,textContent:"",innerHTML:"",replaceChildren(){this.innerHTML="";},querySelector(){return {textContent:"",innerHTML:""}},setAttribute(){}});
    return controls.get(id);
  };
  const anchorStart=ownerSource.indexOf("function renderBusinessOrders(rows){");
  const anchorEnd=ownerSource.indexOf("\nasync function advanceStorefrontOrder(",anchorStart);
  assert(anchorStart>=0&&anchorEnd>anchorStart,"Owner order renderer must exist");
  const context={
    rows,ownerPaystackCaptureEnabled:captureEnabled,ownerOrdersHistoryMode:true,
    currentBusiness:{id:"synthetic-business"},
    $:get,escapeHtml:String,formatOrderMoney:n=>"R"+Number(n).toFixed(2),
    Date,Number,String,Array,Boolean,console
  };
  vm.runInNewContext(ownerSource.slice(anchorStart,anchorEnd)+"\nrenderBusinessOrders(rows);",context);
  return get("ownerOrdersList").innerHTML;
}
test("completed legacy card orders cannot display Paystack capture when production is disabled",()=>{
  const rows=[{id:"synthetic-card",business_id:"synthetic-business",payment_method:"card",payment_status:"pending",status:"completed",items:[],subtotal:75,created_at:"2026-12-08T00:00:00Z"}];
  const disabled=renderOwnerOrders(false,rows);
  assert(!disabled.includes("data-request-card-capture"),"capture control must not render while disabled");
  assert(disabled.includes("Awaiting payment"),"legacy card order remains visible in history");
  const enabled=renderOwnerOrders(true,rows);
  assert(enabled.includes("data-request-card-capture"),"isolated enabled preview retains capture control");
});
test("cash receipt and collection PIN controls are unaffected by disabled card mode",()=>{
 const cash=[{id:"synthetic-cash",business_id:"synthetic-business",payment_method:"pay_on_collection",payment_status:"unpaid",status:"completed",items:[],subtotal:100,created_at:"2026-12-08T00:00:00Z"}];
 const markup=renderOwnerOrders(false,cash);
 assert(markup.includes("data-confirm-cash-payment"));
 assert(!markup.includes("data-request-card-capture"));
 assert(ownerSource.includes("data-verify-collection-pin"),"PIN source preserved");
 assert(ownerSource.includes('client.rpc("confirm_storefront_order_cash_payment"'),"cash RPC preserved");
 assert(ownerSource.includes('client.rpc("verify_storefront_order_collection_pin"'),"collection PIN RPC preserved");
 assert(storefrontSource.includes('const cardSelected=method==="online"&&selectedProvider==="Paystack"'));
 assert(storefrontSource.includes('method!=="pay_on_collection"&&!cardSelected'));
 assert(storefrontSource.includes("config?.paystackEnabled===true"));
 assert(fs.readFileSync(path.join(__dirname,"..","payment-selection.js"),"utf8").includes('"Ozow"'));
});
test("disabled owner card capture refuses direct invocation before any auth or network access",async()=>{
 const start=ownerSource.indexOf("async function checkOrRequestStorefrontCardCapture(orderId,button){");
 const end=ownerSource.indexOf("\nlet paymentsLoadSequence=",start);
 assert(start>=0&&end>start);
 let authCalls=0;
 const context={
  ownerPaystackCaptureEnabled:false,
  ownerOrdersRows:[{id:"synthetic-card",payment_method:"card",status:"completed",payment_status:"pending"}],
  loadAuth(){authCalls++;throw Error("auth must not be touched");},
  window:{fetch(){throw Error("network must not be touched");}}
 };
 vm.runInNewContext(ownerSource.slice(start,end),context);
 await context.checkOrRequestStorefrontCardCapture("synthetic-card",{disabled:false});
 assert.equal(authCalls,0);
 assert.match(ownerSource,/if\(captureButton\)\{event\.preventDefault\(\);event\.stopPropagation\(\);if\(ownerPaystackCaptureEnabled\)/);
});
test("owner capture flag is established only by the trusted isolated server config",async()=>{
 const start=ownerSource.indexOf("let paymentIntegrationOwnerConfig=null;");
 const end=ownerSource.indexOf("\nlet authClient=null",start);
 assert(start>=0&&end>start);
 for(const [config,expected] of [
  [{environment:"production",url:"https://cypbjzbagezdelmemuhb.supabase.co",publishableKey:"sb_publishable_synthetic_123456789",paystackEnabled:false},false],
  [{environment:"production",url:"https://cypbjzbagezdelmemuhb.supabase.co",publishableKey:"sb_publishable_synthetic_123456789",paystackEnabled:true},false],
  [{environment:"payment-preview",url:"https://dkslrhxristaoenngegx.supabase.co",publishableKey:"sb_publishable_synthetic_123456789",paystackEnabled:false},false],
  [{environment:"payment-preview",url:"https://dkslrhxristaoenngegx.supabase.co",publishableKey:"sb_publishable_synthetic_123456789",paystackEnabled:true},true],
 ]) {
  const ctx={fetch:async()=>({ok:true,json:async()=>config}),console};
  vm.runInNewContext(ownerSource.slice(start,end)+"\nthis.verify=async()=>{await configurePaymentIntegrationOwner();return ownerPaystackCaptureEnabled;}",ctx);
  assert.equal(await ctx.verify(),expected);
 }
});
