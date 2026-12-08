"use strict";

const assert=require("node:assert/strict");
const test=require("node:test");
const {Readable}=require("node:stream");
const {resolvePaymentMode,getPaymentAccess}=require("../server/paystack/mode.cjs");
const {createPaystackRouter}=require("../server/paystack/router.cjs");
const {createPaymentRuntime}=require("../server/paystack/runtime.cjs");

function testEnvironment(overrides={}) {
 return {
  PAYSTACK_PAYMENT_MODE:"test",
  PAYSTACK_TEST_MODE:"true",
  PAYSTACK_SECRET_KEY:"sk_test_synthetic_only",
  PAYSTACK_PREAUTHORIZATION_APPROVAL_REFERENCE:"synthetic_approval",
  VERCEL_ENV:"preview",
  VERCEL_GIT_COMMIT_REF:"feat/paystack-main-integration",
  STORENEST_PAYMENT_SUPABASE_URL:"https://dkslrhxristaoenngegx.supabase.co",
  STORENEST_PAYMENT_SUPABASE_PUBLISHABLE_KEY:"sb_publishable_synthetic_test_only",
  STORENEST_PAYMENT_SUPABASE_SERVICE_ROLE_KEY:"sb_secret_synthetic_test_only",
  ...overrides,
 };
}
function response(){
 return {
  headers:{},statusCode:200,setHeader(key,value){this.headers[key]=value;},
  status(code){this.statusCode=code;return this;},
  json(body){this.body=body;return this;},
 };
}
test("payment mode defaults to disabled and rejects misspelled or untrusted values",()=>{
 for(const value of [undefined,null,"","TRUE","Test","enabled","live-now","unknown"]){
  assert.equal(resolvePaymentMode({PAYSTACK_PAYMENT_MODE:value}),"disabled");
  assert.equal(getPaymentAccess(testEnvironment({PAYSTACK_PAYMENT_MODE:value})).allowed,false);
 }
});
test("test is allowed only with explicitly isolated DEMO S Preview credentials",()=>{
 const safe=testEnvironment();
 assert.deepEqual(getPaymentAccess(safe),{mode:"test",allowed:true});
 for(const changes of [
  {PAYSTACK_TEST_MODE:undefined},{PAYSTACK_TEST_MODE:"false"},
  {PAYSTACK_SECRET_KEY:"sk_live_never_use"},
  {PAYSTACK_SECRET_KEY:undefined},
  {VERCEL_ENV:"production"},{VERCEL_ENV:"development"},
  {VERCEL_GIT_COMMIT_REF:"main"},
  {VERCEL_GIT_COMMIT_REF:"feat/unrelated"},
  {STORENEST_PAYMENT_SUPABASE_URL:"https://cypbjzbagezdelmemuhb.supabase.co"},
  {STORENEST_PAYMENT_SUPABASE_SERVICE_ROLE_KEY:undefined},
  {STORENEST_PAYMENT_SUPABASE_PUBLISHABLE_KEY:undefined},
  {PAYSTACK_PREAUTHORIZATION_APPROVAL_REFERENCE:undefined},
 ]){
  assert.equal(getPaymentAccess({...safe,...changes}).allowed,false,JSON.stringify(Object.keys(changes)));
 }
});
test("live mode remains inert even with live credentials and production environment",()=>{
 const live=testEnvironment({
  PAYSTACK_PAYMENT_MODE:"live",PAYSTACK_TEST_MODE:"false",
  PAYSTACK_SECRET_KEY:"sk_live_synthetic_not_real",
  VERCEL_ENV:"production",VERCEL_GIT_COMMIT_REF:"main",
  STORENEST_PAYMENT_SUPABASE_URL:"https://cypbjzbagezdelmemuhb.supabase.co",
 });
 assert.deepEqual(getPaymentAccess(live),{mode:"live",allowed:false});
 assert.equal(getPaymentAccess({...testEnvironment(),PAYSTACK_PAYMENT_MODE:"live"}).allowed,false);
 assert.throws(()=>createPaymentRuntime({env:live,fetchImpl:()=>assert.fail("provider or database call")}),/disabled/);
});
test("disabled payment routes reject all payment methods before dispatch or body reads",async()=>{
 const operations={
  initialize:"POST",callback:"GET",webhook:"POST",capture:"POST",
  release:"POST",status:"GET",reconcile:"POST",
 };
 let called=0;
 const handlers=Object.fromEntries(Object.keys(operations).map(op=>[op,()=>{
  called++;throw new Error("disallowed request reached payment handler");
 }]));
 const router=createPaystackRouter({env:testEnvironment({PAYSTACK_PAYMENT_MODE:"disabled"}),handlers});
 for(const [operation,method] of Object.entries(operations)){
  const req=Readable.from([Buffer.from("body should not be read")]);
  req.query={operation};req.method=method;req.headers={"content-type":"application/json"};
  const res=response();await router(req,res);
  assert.equal(res.statusCode,503);
  assert.deepEqual(res.body,{error:"paystack_payments_disabled"});
  assert.equal(res.headers["Cache-Control"],"no-store");
 }
 assert.equal(called,0);
});
test("production payment routes cannot dispatch, even with explicit test or live selection",async()=>{
 for(const mode of ["disabled","test","live"]){
  let called=0;
  const router=createPaystackRouter({
   env:testEnvironment({VERCEL_ENV:"production",VERCEL_GIT_COMMIT_REF:"main",PAYSTACK_PAYMENT_MODE:mode}),
   handlers:{initialize(){called++;throw new Error("payment executed")}},
  });
  const res=response();
  await router({query:{operation:"initialize"},method:"POST",headers:{}},res);
  assert.equal(res.statusCode,503);
  assert.equal(called,0);
 }
});
test("disabled production payment paths preserve storefront config for normal StoreNest auth",async()=>{
 const router=createPaystackRouter({env:{VERCEL_ENV:"production"}});
 const res=response();
 await router({query:{operation:"storefront-config"},method:"GET",headers:{}},res);
 assert.equal(res.statusCode,200);
 assert.equal(res.body.environment,"production");
 assert.equal(res.body.url,"https://cypbjzbagezdelmemuhb.supabase.co");
 assert(!JSON.stringify(res.body).includes("secret"));
});
test("payment runtime refuses missing mode even when a DEMO S test key is present",()=>{
 let calls=0;
 assert.throws(()=>createPaymentRuntime({
  env:testEnvironment({PAYSTACK_PAYMENT_MODE:undefined}),
  fetchImpl(){calls++;throw Error("unexpected network")},
 }),/disabled/);
 assert.equal(calls,0);
});

test("storefront advertises card availability only for authorized isolated Test Mode",()=>{
 const {resolveStorefrontConfig}=require("../server/paystack/storefront-config.cjs");
 const safe=testEnvironment();
 assert.equal(resolveStorefrontConfig(safe).paystackEnabled,true);
 assert.equal(resolveStorefrontConfig({...safe,PAYSTACK_PAYMENT_MODE:"disabled"}).paystackEnabled,false);
 assert.equal(resolveStorefrontConfig({...safe,PAYSTACK_PAYMENT_MODE:"live"}).paystackEnabled,false);
 assert.equal(resolveStorefrontConfig({...safe,VERCEL_ENV:"production"}).paystackEnabled,false);
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"..","storefront.html"),"utf8");
 assert.ok(source.includes("config?.paystackEnabled===true"),"Storefront checks the server-side card switch");
});
