"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const start = require("../server/facebook/oauth-start.cjs");
const callback = require("../server/facebook/oauth-callback.cjs");

function response() {
  return {
    statusCode: 200, headers: {}, body: null,
    setHeader(key, value) { this.headers[key] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; }
  };
}
test("OAuth start reports unavailable without server credential", async () => {
  const prev = process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  try {
    const res = response();
    await start({method:"GET",headers:{}},res);
    assert.equal(res.statusCode,200);
    assert.equal(res.body.available,false);
  } finally {
    if(prev===undefined) delete process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
    else process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY=prev;
  }
});
test("OAuth rejects anonymous POST before any provider request", async () => {
  const prevKey=process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  const prevId=process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID;
  process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY="test-only";
  process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID="123456789";
  try {
    const res=response();
    await start({method:"POST",headers:{"content-type":"application/json"},
      body:{businessId:"00000000-0000-4000-8000-000000000001"}},res);
    assert.equal(res.statusCode,401);
    assert.equal(res.body.error,"sign_in_required");
  } finally {
    if(prevKey===undefined)delete process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
    else process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY=prevKey;
    if(prevId===undefined)delete process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID;
    else process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID=prevId;
  }
});
test("OAuth callback rejects missing state cookie", async () => {
  const prev=process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY="test-only";
  try {
    const res=response();
    await callback({method:"GET",headers:{cookie:""},query:{state:"a".repeat(64),code:"dummy"}},res);
    assert.equal(res.statusCode,400);
    assert.match(res.body,/cancelled or invalid/);
  } finally {
    if(prev===undefined)delete process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
    else process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY=prev;
  }
});

test("OAuth start issues a scoped redirect and short-lived HttpOnly state cookie", async () => {
  const oldFetch=global.fetch;
  const prevKey=process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  const prevId=process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID;
  process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY="test-only";
  process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID="123456789";
  let calls=0;
  global.fetch=async (_url,options) => {
    calls+=1;
    assert.match(options.headers.Authorization,/^Bearer /);
    return {ok:true,json:async()=>[{meta_app_id:"1382418237179041",
      oauth_redirect_url:"https://storenest-eight.vercel.app/api/facebook/oauth/callback"}]};
  };
  try {
    const res=response();
    await start({method:"POST",headers:{"content-type":"application/json",
      authorization:"Bearer "+"t".repeat(30)},
      body:{businessId:"00000000-0000-4000-8000-000000000001"}},res);
    assert.equal(calls,1);
    assert.equal(res.statusCode,200);
    const url=new URL(res.body.authorization_url);
    assert.equal(url.hostname,"www.facebook.com");
    assert.equal(url.searchParams.get("config_id"),"123456789");
    assert.equal(url.searchParams.get("client_id"),"1382418237179041");
    assert.match(res.headers["Set-Cookie"],/HttpOnly; Secure; SameSite=Lax/);
    assert.match(res.headers["Set-Cookie"],/Max-Age=600/);
    assert.equal(res.body.authorization_url.includes("test-only"),false);
  } finally {
    global.fetch=oldFetch;
    if(prevKey===undefined)delete process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
    else process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY=prevKey;
    if(prevId===undefined)delete process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID;
    else process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID=prevId;
  }
});
test("OAuth callback rejects mismatched cookie without contacting Meta", async () => {
  const oldFetch=global.fetch;
  const prev=process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY="test-only";
  global.fetch=()=>{throw new Error("No provider request should occur")};
  try {
    const res=response();
    await callback({method:"GET",headers:{cookie:"storenest_fb_oauth="+"b".repeat(64)},
      query:{state:"a".repeat(64),code:"dummy"}},res);
    assert.equal(res.statusCode,400);
    assert.match(res.body,/cancelled or invalid/);
    assert.match(res.headers["Set-Cookie"],/Max-Age=0/);
  } finally {
    global.fetch=oldFetch;
    if(prev===undefined)delete process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
    else process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY=prev;
  }
});

test("Shared API router keeps Facebook operations gated and original Paystack routing", async () => {
  const api = require("../api/paystack.js");
  const oldKey = process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  const oldMode = process.env.PAYSTACK_TEST_MODE;
  delete process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  process.env.PAYSTACK_TEST_MODE="false";
  try {
    const fb = response();
    await api({method:"GET",headers:{},query:{operation:"facebook-start"}},fb);
    assert.equal(fb.statusCode,200);
    assert.equal(fb.body.available,false);
    const payment = response();
    await api({method:"POST",headers:{},query:{operation:"initialize"}},payment);
    assert.equal(payment.statusCode,503);
    assert.equal(payment.body.error,"paystack_payments_disabled");
  } finally {
    if(oldKey===undefined) delete process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
    else process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY=oldKey;
    if(oldMode===undefined)delete process.env.PAYSTACK_TEST_MODE;
    else process.env.PAYSTACK_TEST_MODE=oldMode;
  }
});

test("Different StoreNest businesses initiate isolated Facebook OAuth states", async () => {
  const oldFetch = global.fetch;
  const oldKey = process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  const oldId = process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID;
  process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY = "test-only";
  process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID = "1009209685590003";
  const businesses = [
    "00000000-0000-4000-8000-000000000001",
    "00000000-0000-4000-8000-000000000002"
  ];
  const recorded = [];
  global.fetch = async (_url, options) => {
    assert.match(String(_url), /facebook_oauth_begin$/);
    recorded.push(JSON.parse(options.body));
    return {ok:true,json:async()=>[{meta_app_id:"1382418237179041",
      oauth_redirect_url:"https://storenest-eight.vercel.app/api/facebook/oauth/callback"}]};
  };
  try {
    const states = [];
    for (const businessId of businesses) {
      const res = response();
      await start({method:"POST",headers:{"content-type":"application/json",
        authorization:"Bearer "+"t".repeat(30)},body:{businessId}},res);
      assert.equal(res.statusCode,200);
      const url = new URL(res.body.authorization_url);
      const state = url.searchParams.get("state");
      assert.match(state,/^[0-9a-f]{64}$/);
      assert.match(res.headers["Set-Cookie"],new RegExp("storenest_fb_oauth="+state));
      states.push(state);
    }
    assert.equal(recorded.length,2);
    assert.deepEqual(recorded.map(x=>x.p_business_id),businesses);
    assert.notEqual(states[0],states[1]);
    assert.notEqual(recorded[0].p_state_hash,recorded[1].p_state_hash);
    assert.equal(recorded.every(x=>!JSON.stringify(x).includes("access_token")),true);
  } finally {
    global.fetch = oldFetch;
    if(oldKey===undefined)delete process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
    else process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY=oldKey;
    if(oldId===undefined)delete process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID;
    else process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID=oldId;
  }
});

test("Facebook authorization schema is keyed by business, not by Facebook account", () => {
  const fs=require("node:fs");
  const sql=fs.readFileSync(require("node:path").join(__dirname,"../server/facebook/oauth-schema.sql"),"utf8");
  assert.match(sql,/create table if not exists private\.facebook_user_authorizations\s*\(\s*business_id uuid primary key/i);
  assert.match(sql,/on conflict\(business_id\) do update/i);
  assert.match(sql,/b\.id=v_attempt\.business_id and b\.owner_id=v_attempt\.user_id/i);
  assert.match(sql,/vault\.create_secret\(p_access_token\)/i);
  assert.doesNotMatch(sql,/facebook_user_id\s+text\s+unique/i);
});
