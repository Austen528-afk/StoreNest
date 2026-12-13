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

test("Facebook Page API rejects anonymous selection without contacting providers", async () => {
  const pageApi = require("../server/facebook/pages.cjs");
  const oldKey = process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  const oldFetch = global.fetch;
  process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY = "test-only";
  global.fetch = () => {throw Error("No upstream requests allowed")};
  try {
    const res = response();
    await pageApi({method:"POST",headers:{"content-type":"application/json"},
      body:{action:"select",businessId:"00000000-0000-4000-8000-000000000001",pageId:"123"}},res);
    assert.equal(res.statusCode,401);
    assert.equal(res.body.error,"sign_in_required");
  } finally {
    global.fetch=oldFetch;
    if(oldKey===undefined)delete process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
    else process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY=oldKey;
  }
});

test("Facebook Page selections are authorized, validated against Meta and isolated by business", async () => {
  const pageApi = require("../server/facebook/pages.cjs");
  const oldKey=process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  const oldFetch=global.fetch;
  process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY="test-only";
  const businessA="00000000-0000-4000-8000-000000000001";
  const businessB="00000000-0000-4000-8000-000000000002";
  const writes=[];
  global.fetch=async(url,opts)=>{
    const u=String(url);
    if(u.endsWith("/auth/v1/user")) return {ok:true,json:async()=>({id:"00000000-0000-4000-8000-000000000099"})};
    if(u.endsWith("/facebook_page_server_context")) {
      const b=JSON.parse(opts.body).p_business_id;
      return {ok:true,json:async()=>[{
        access_token:b===businessA?"secret-A":"secret-B",
        selected_page_id:null,selected_page_name:null
      }]};
    }
    if(u.startsWith("https://graph.facebook.com/")) {
      assert.match(opts.headers.Authorization,/^Bearer secret-[AB]$/);
      const isA=opts.headers.Authorization.endsWith("A");
      if(u.endsWith("me?fields=id,name,picture.type(small)")) return {ok:true,json:async()=>({id:"123",name:isA?"Owner A":"Owner B",access_token:"must-not-return"})};
      return {ok:true,json:async()=>({data:[{id:isA?"111":"222",name:isA?"Page A":"Page B"}]})};
    }
    if(u.endsWith("/facebook_page_server_select")) {
      writes.push(JSON.parse(opts.body));
      return {ok:true,json:async()=>true};
    }
    throw Error("Unexpected request");
  };
  const invoke=async(b,action,pageId)=>{
    const res=response();
    await pageApi({method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+"t".repeat(30)},
      body:{businessId:b,action,...(pageId?{pageId}:{})}},res);
    return res;
  };
  try {
    assert.deepEqual((await invoke(businessA,"profile")).body,{name:"Owner A"});
    assert.deepEqual((await invoke(businessB,"profile")).body,{name:"Owner B"});
    const a=await invoke(businessA,"list");
    const b=await invoke(businessB,"list");
    assert.deepEqual(a.body.pages,[{id:"111",name:"Page A"}]);
    assert.deepEqual(b.body.pages,[{id:"222",name:"Page B"}]);
    assert.equal(JSON.stringify(a.body).includes("secret-"),false);
    const denied=await invoke(businessA,"select","222");
    assert.equal(denied.statusCode,403);
    assert.equal(writes.length,0);
    const selected=await invoke(businessA,"select","111");
    assert.equal(selected.statusCode,200);
    assert.deepEqual(selected.body.selectedPage,{id:"111",name:"Page A"});
    assert.equal(writes.length,1);
    assert.equal(writes[0].p_business_id,businessA);
    assert.equal(writes[0].p_page_id,"111");
  } finally {
    global.fetch=oldFetch;
    if(oldKey===undefined)delete process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
    else process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY=oldKey;
  }
});

test("Facebook Page API rejects incomplete Meta pagination rather than losing Page choices", async () => {
  const api=require("../server/facebook/pages.cjs");
  const oldKey=process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  const oldFetch=global.fetch;
  process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY="test-only";
  global.fetch=async(url)=>{
    const u=String(url);
    if(u.endsWith("/auth/v1/user"))return {ok:true,json:async()=>({id:"00000000-0000-4000-8000-000000000099"})};
    if(u.endsWith("/facebook_page_server_context"))return {ok:true,json:async()=>[{access_token:"secret"}]};
    return {ok:true,json:async()=>({data:[{id:"111",name:"A"}],paging:{next:"https://example.test/next"}})};
  };
  try {
    const res=response();
    await api({method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+"t".repeat(30)},
      body:{action:"list",businessId:"00000000-0000-4000-8000-000000000001"}},res);
    assert.equal(res.statusCode,502);
    assert.equal(res.body.error,"facebook_pages_unavailable");
  } finally {
    global.fetch=oldFetch;
    if(oldKey===undefined)delete process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
    else process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY=oldKey;
  }
});

test("Callback requires confirmed Vault write before redirecting to dashboard", async t=>{
  const original=process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY="test";
  t.after(()=>{
    if (original===undefined) delete process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
    else process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY=original;
  });
  const state="b".repeat(64);
  let saved=false;
  t.mock.method(global,"fetch",async(url,opts)=>{
    let value;
    if(url.endsWith("facebook_oauth_validate")) value=true;
    else if(url.endsWith("facebook_oauth_credentials")) value=[{meta_app_id:"12345",meta_app_secret:"dummy",
      oauth_redirect_url:"https://storenest-eight.vercel.app/api/facebook/oauth/callback"}];
    else if(url.endsWith("oauth/access_token")) value={access_token:"private-test-token"};
    else if(url.endsWith("me?fields=id")) value={id:"123"};
    else {
      assert.ok(url.endsWith("facebook_oauth_finish"));
      const args=JSON.parse(opts.body);
      assert.equal(args.p_access_token,"private-test-token");
      assert.equal(args.p_fb_user_id,"123");
      assert.equal(args.p_state_hash,require("node:crypto").createHash("sha256").update(state).digest("hex"));
      value=saved;
    }
    return {ok:true,json:async()=>value};
  });
  for(saved of [false,true]){
    const res=response();
    await callback({method:"GET",query:{state,code:"dummy"},headers:{cookie:"storenest_fb_oauth="+state}},res);
    assert.equal(res.statusCode,saved?303:400);
    assert.equal(res.headers.Location,saved?"/business-owner.html#facebook":undefined);
    if(!saved) assert.match(res.body,/saving the connection/);
    assert.doesNotMatch(JSON.stringify(res),/private-test-token/);
  }
});

test("Facebook display fields, expired authorization and scoped disconnect",async t=>{
  const api=require("../server/facebook/pages.cjs");
  const key="STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY";
  const previous=process.env[key];
  process.env[key]="test-only";
  t.after(()=>{if(previous===undefined) delete process.env[key];else process.env[key]=previous;});
  const businessId="00000000-0000-4000-8000-000000000101";
  const owner="00000000-0000-4000-8000-000000000102";
  let expired=false,allowed=true,parameters;
  t.mock.method(global,"fetch",async(url,opts)=>{
    const ok=value=>({ok:true,json:async()=>value});
    if(url.endsWith("/auth/v1/user")) return ok({id:owner});
    if(url.endsWith("facebook_server_disconnect")){
      parameters=JSON.parse(opts.body);
      return ok(allowed);
    }
    if(url.endsWith("facebook_page_server_context")) return ok([{access_token:"synthetic-token"}]);
    if(expired) return {ok:false,json:async()=>({error:{code:190,message:"synthetic-token"}})};
    const account={name:"Test",id:"123",access_token:"synthetic-token",picture:{data:{url:"https://safe.fbcdn.net/test.jpg"}}};
    return url.includes("me/accounts") ? ok({data:[account,
      {...account,id:"124",picture:{data:{url:"https://safe.fbcdn.net/p?access_token=synthetic-token"}}},
      {...account,id:"125",picture:{data:{url:"https://untrusted.invalid/p"}}}]}) : ok(account);
  });
  async function call(action){
    const res=response();
    await api({method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+"x".repeat(30)},
      body:{action,businessId,userId:businessId}},res);
    assert.doesNotMatch(JSON.stringify(res),/synthetic-token/);
    return res.body;
  }
  assert.deepEqual(await call("profile"),{name:"Test",picture:"https://safe.fbcdn.net/test.jpg"});
  const list=await call("list");
  assert.deepEqual(list.pages.map(p=>p.picture),["https://safe.fbcdn.net/test.jpg",undefined,undefined]);
  expired=true;
  for(const action of ["profile","list"]) assert.equal((await call(action)).error,"authorization_expired");
  assert.deepEqual(await call("disconnect"),{disconnected:true});
  assert.deepEqual(parameters,{p_business_id:businessId,p_user_id:owner});
  allowed=false;
  assert.equal((await call("disconnect")).error,"disconnect_failed");
});

test("Facebook product management stays read-only and separate from publishing",()=>{
  const fs=require("node:fs");
  const file=name=>fs.readFileSync(require("node:path").join(__dirname,"..",name),"utf8");
  const script=file("facebook-products.js");
  assert.doesNotMatch(script,/\bfetch\s*\(|\.(?:rpc|insert|upsert|update|delete)\s*\(|graph\.facebook\.com/);
  assert.match(script,/\.eq\("owner_id",owner\)/);
  assert.match(script,/\.eq\("business_id",id\)\.eq\("item_type","product"\)/);
  assert.match(script,/action\.disabled = true/);
  assert.match(file("business-owner.html"),/src="\/facebook-products\.js/);
  assert.match(file("storefront.html"),/openProductGallery\(requested.id,null\)/);
});
