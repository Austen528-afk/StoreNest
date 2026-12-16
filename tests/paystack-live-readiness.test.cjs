"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createLiveReadinessClients } = require("../server/paystack/live-readiness.cjs");
const { getPaymentAccess } = require("../server/paystack/mode.cjs");

// Nonfunctional sample values, never real credentials.
const env = Object.freeze({
  VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main",
  PAYSTACK_PAYMENT_MODE: "live", PAYSTACK_TEST_MODE: "false",
  PAYSTACK_LIVE_SECRET_KEY: ["sk","live","example_for_tests"].join("_"),
  PAYSTACK_LIVE_PREAUTHORIZATION_APPROVAL_REFERENCE: "sample-approved",
  STORENEST_LIVE_PAYMENT_SUPABASE_URL: "https://cypbjzbagezdelmemuhb.supabase.co",
  STORENEST_LIVE_PAYMENT_SUPABASE_PUBLISHABLE_KEY: ["sb","publishable","example_only_not_real"].join("_"),
  STORENEST_LIVE_PAYMENT_SUPABASE_SERVICE_ROLE_KEY: ["sb","secret","example_only_not_real"].join("_")
});

const id = "00000000-0000-4000-8000-000000000001";
const calls = [];
async function fakeFetch(url, init) {
  calls.push({url,method:init.method,redirect:init.redirect,auth:!!init.headers.Authorization});
  if (url.startsWith("https://cypbjzbagezdelmemuhb.supabase.co/"))
    return {ok:true, text:async()=>JSON.stringify([{id,slug:"dinos"}])};
  if (url.includes("/subaccount/"))
    return {ok:true, text:async()=>JSON.stringify({status:true,data:{subaccount_code:"ACCT_example123"}})};
  return {ok:true, text:async()=>JSON.stringify({status:true,data:{reference:"reference_1234"}})};
}

test("readiness clients are read-only and never enable payment processing",async()=>{
  const clients=createLiveReadinessClients({env,fetchImpl:fakeFetch});
  assert.equal((await clients.inspectDinosBusiness()).businessId,id);
  assert.equal((await clients.inspectSubaccount("ACCT_example123")).verified,true);
  assert.equal((await clients.inspectPreauthorization("reference_1234")).verifiedReference,"reference_1234");
  assert.equal(calls.length,3);
  assert(calls.every(c=>c.method==="GET"&&c.redirect==="error"));
  assert.deepEqual(getPaymentAccess(env),{mode:"live",allowed:false});
});

test("invalid environment or identifiers fail before network calls",async()=>{
  assert.throws(()=>createLiveReadinessClients({env:{...env,VERCEL_ENV:"preview"},fetchImpl:fakeFetch}));
  const clients=createLiveReadinessClients({env,fetchImpl:fakeFetch});
  const count=calls.length;
  await assert.rejects(clients.inspectSubaccount("../unsafe"),TypeError);
  await assert.rejects(clients.inspectPreauthorization("../unsafe"),TypeError);
  assert.equal(calls.length,count);
});

test("readiness rejects mismatched provider responses",async()=>{
 const clients=createLiveReadinessClients({env,fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify({status:true,data:{subaccount_code:"ACCT_other"}})})});
 await assert.rejects(clients.inspectSubaccount("ACCT_example123"),/verification failed/);
});
