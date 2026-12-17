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
  process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID = "9".repeat(12);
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

test("Facebook controls use the authenticated server route and keep catalogue reads separate",()=>{
  const fs=require("node:fs");
  const file=name=>fs.readFileSync(require("node:path").join(__dirname,"..",name),"utf8");
  const script=file("facebook-products.js");
  assert.doesNotMatch(script,/\.(?:rpc|insert|upsert|update|delete)\s*\(|graph\.facebook\.com/);
  assert.match(script,/\.eq\("owner_id",owner\)/);
  assert.ok(script.includes('.eq("business_id",id).in("item_type",["product","service"])'));
  assert.match(script,/action\.disabled = busy \|\| !record/);
  assert.match(script,/confirmBox\.showModal\(\)/);
  assert.match(script,/fetch\("\/api\/facebook\/pages"/);
  assert.match(file("business-owner.html"),/src="\/facebook-products\.js/);
  assert.match(file("storefront.html"),/openProductGallery\(requested.id,null\)/);
});

const permissionApi = require("../server/facebook/pages.cjs");
const businessId = "00000000-0000-4000-8000-000000000002";
const ownerId = "00000000-0000-4000-8000-000000000001";
const headers = {"content-type":"application/json",authorization:"Bearer "+"a".repeat(40)};
const scopes = ["pages_show_list","pages_manage_posts","pages_read_engagement"];
const config = {meta_app_id:"123456",meta_app_secret:"test-secret",oauth_redirect_url:"https://storenest-eight.vercel.app/api/facebook/oauth/callback"};

function facebookFixture(t, modify=()=>{}) {
  const env=process.env;
  for (const [key,value] of Object.entries({STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY:"test-key",STORENEST_FACEBOOK_LOGIN_CONFIG_ID:"1234567"})) {
    const prior=env[key];
    env[key]=value;
    t.after(()=>{if(prior===undefined) delete env[key]; else env[key]=prior});
  }
  const calls=[];
  let hash;
  t.mock.method(global,"fetch",async (url,options)=>{
    const path=new URL(url).pathname.split("/").pop();
    const params=typeof options.body==="string" && options.body.startsWith("{")?JSON.parse(options.body):{};
    calls.push({path,params,method:options.method,url,auth:options.headers.Authorization});
    const page=options.headers.Authorization==="Bearer private-page" || url.includes("input_token=private-page");
    if (path==="facebook_oauth_begin") hash=params.p_state_hash;
    const body={
      user:{id:ownerId},facebook_page_server_context:params.p_business_id===businessId?
        [{access_token:"private-user",selected_page_id:"77"}]:[],
      facebook_oauth_credentials:[config],facebook_oauth_begin:[config],facebook_oauth_validate:hash===params.p_state_hash,
      facebook_oauth_finish:hash===params.p_state_hash,facebook_page_server_select:true,
      access_token:{access_token:"private-new"},
      debug_token:{data:{type:page?"PAGE":"USER",app_id:"123456",is_valid:true,expires_at:0,scopes:[...scopes]}},
      permissions:{data:scopes.map(permission=>({permission,status:"granted"}))},
      accounts:{data:[{id:"77",name:"Test Page",tasks:["CREATE_CONTENT"],access_token:"private-page"}]},
      me:{id:page?"77":"444"},posts:{data:[{id:"private-post"}]}
    }[path];
    return modify(path,body,page,params,options) || Response.json(body);
  });
  return calls;
}
async function permissions(id=businessId) {
  const res=response();
  await permissionApi({method:"POST",headers,body:{action:"permissions",businessId:id,pageId:"99",userId:"forged"}},res);
  assert.doesNotMatch(JSON.stringify(res.body),/private-|test-secret|test-key|access_token/);
  assert.equal(res.headers["Cache-Control"],"no-store");
  return res.body;
}
test("permission checker scopes all reads to the verified owner and stored Page",async t=>{
  const calls=facebookFixture(t);
  assert.equal((await permissions(ownerId)).error,"facebook_authorization_required");
  assert.equal(calls.length,2);
  const result=await permissions();
  assert.equal(result.ready,true);
  assert.equal(result.read,"verified");
  assert.deepEqual(calls[3].params,{p_business_id:businessId,p_user_id:ownerId});
  const graph=calls.filter(c=>c.url.startsWith("https://graph.facebook.com/"));
  assert.equal(graph.length,6);
  assert.ok(graph.every(c=>c.method==="GET"));
  assert.equal(graph.at(-1).auth,"Bearer private-page");
  assert.match(graph.at(-1).url,/\/77\/posts/);
});
for (const [name,endpoint,change,key,expected] of [
  ["declined","permissions",b=>{b.data[1].status="declined"},"pages_manage_posts","missing"],
  ["absent","permissions",b=>{b.data.pop()},"pages_read_engagement","missing"],
  ["expired grant","permissions",b=>{b.data[0].status="expired"},"pages_show_list","expired"],
  ["incomplete","permissions",b=>{b.data=[];b.paging={next:"private-next"}},"pages_show_list","unverified"],
  ["expired account","debug_token",b=>{b.data.expires_at=1},"account","expired"],
  ["expired data access","debug_token",b=>{b.data.data_access_expires_at=1},"account","expired"],
  ["expired without metadata","debug_token",b=>{b.data={is_valid:false,error:{code:190,error_subcode:463}}},"account","expired"],
  ["invalid","debug_token",b=>{b.data.is_valid=false},"account","invalid"],
  ["wrong app","debug_token",b=>{b.data.app_id="555"},"account","unverified"],
  ["wrong target","debug_token",b=>{b.data.granular_scopes=[{scope:scopes[1],target_ids:["99"]}]},"pages_manage_posts","missing"],
  ["missing task","accounts",b=>{b.data[0].tasks=["ANALYZE"]},"task","missing"],
  ["lost Page","accounts",b=>{b.data=[]},"page","missing"],
  ["no saved Page","facebook_page_server_context",b=>{b[0].selected_page_id=null},"page","not_selected"],
  ["different Page","me",b=>{b.id="99"},"pageToken","invalid"],
  ["expired Page","debug_token",(b,page)=>{if(page)b.data.expires_at=1},"pageToken","expired"],
  ["missing Page grant","debug_token",(b,page)=>{if(page)b.data.scopes.pop()},"pages_read_engagement","missing"],
  ["revoked","permissions",()=>Response.json({error:{code:190}},{status:400}),"account","invalid"],
  ["API failure","posts",()=>{throw Error("private-error")},"read","unverified"]
]) test("permissions fail closed: "+name,async t=>{
  facebookFixture(t,(path,b,page)=>path===endpoint && change(b,page));
  const result=await permissions();
  assert.equal(result.ready,false);
  assert.equal(result[key]??result.permissions[key],expected);
});

for (const scenario of ["restore","tamper","lost","restore failure"]) test("permission rerequest: "+scenario,async t=>{
  const calls=facebookFixture(t,(path,b)=>{
    if (scenario==="lost" && path==="accounts") b.data=[];
    if (scenario==="restore failure" && path==="facebook_page_server_select") return Response.json(false);
  });
  const res=response();
  await start({method:"POST",headers,body:{businessId,reauthorize:true,pageId:"99"}},res);
  const url=new URL(res.body.authorization_url);
  assert.equal(url.searchParams.get("auth_type"),"rerequest");
  assert.equal(url.searchParams.get("config_id"),"1234567");
  assert.ok(!url.href.includes(ownerId));
  let cookie=res.headers["Set-Cookie"];
  assert.match(cookie,/\.77;.*HttpOnly; Secure/);
  assert.doesNotMatch(cookie,/private-/);
  if (scenario==="tamper") cookie=cookie.replace(".77;",".99;");
  const back=response();
  await callback({method:"GET",headers:{cookie},query:{state:url.searchParams.get("state"),code:"test"}},back);
  if (["lost","tamper"].includes(scenario)) {
    assert.ok(back.statusCode>=400);
    assert.ok(!calls.some(c=>c.path==="facebook_oauth_finish"));
  } else {
    assert.deepEqual(calls.at(-1).params,{p_business_id:businessId,p_user_id:ownerId,p_page_id:"77",p_page_name:"Test Page"});
    assert.equal(back.statusCode,scenario==="restore"?303:409);
    if (scenario==="restore failure") assert.match(back.body,/fb_error=page/);
  }
});

function manualFixture(t,scenario="",viaVercel=false) {
  const business="ffb63b63-ecd0-4c34-8136-50af201c1f68", pageId="1420850784453881";
  const itemId="8921b7dc-fa38-4a76-a2a9-ce12e2531bb9";
  let post=pageId+"_823", sequence=822;
  const image="https://cypbjzbagezdelmemuhb.supabase.co/storage/v1/object/public/storenest-product-media/"+ownerId+"/"+business+"/photo.jpg";
  const path="/shop/dinos/"+itemId;
  const link="https://storenest-eight.vercel.app"+path;
  const digestFor=format=>require("node:crypto").createHash("sha256")
    .update(JSON.stringify([format,path+(format==="standard"?"?format=standard":""),"King Kota","R25.00","Chips",image])).digest("hex");
  const row={phase:"unpublished",version:"0",stamp:"now",format:scenario==="legacy"?"standard":"premium"};
  if (scenario==="legacy") {
    row.phase="published";
    row.post=post;
    sequence=823;
  }
  const writes=[];
  let archiveAttempts=0, removed=false, lag=scenario==="lag";
  const calls=facebookFixture(t,(path,b,page,p,o)=>{
    if (path==="facebook_manual_confirm_absent") {
      if (scenario==="changedGrant" || (scenario==="interrupted" && !archiveAttempts++)) return Response.json(null);
      if (p.p_version!==row.version || p.p_post!==row.post || p.p_authorized!==row.stamp ||
          p.p_owner!==ownerId || !["published","removing","deleted"].includes(row.phase)) return Response.json(null);
      row.phase="unpublished";
      row.version=String(+row.version+1);
      row.post=null;
      return Response.json(row);
    }
    if (path==="facebook_manual_step") {
      if (p.p_owner!==ownerId || p.p_business!==business || p.p_page!==pageId || p.p_item!==itemId || scenario==="wrongOwner")
        return Response.json(null);
      if (p.p_action==="status") return Response.json(row);
      if (p.p_version!==row.version) return Response.json(null);
      if (p.p_action==="remove") return Response.json(null);
      if (p.p_action==="publish" || (scenario==="oldLedger" && p.p_action.startsWith("publish_"))) return Response.json(null);
      if (p.p_action.startsWith("select_")) row.format=p.p_action.split("_")[1];
      const transitions={["publish_"+row.format+"_v2"]:"publishing",select_standard_v2:"unpublished",
        select_premium_v2:"unpublished",record:"checking",verified:"published",remove_v2:"removing",ack:"deleted",absent:"unpublished",cancel:"unpublished"};
      row.version=String(+row.version+1);
      row.phase=p.p_action==="cancel" && row.phase==="removing" ? "published" : transitions[p.p_action];
      if (p.p_post) row.post=p.p_post;
      if (row.phase==="unpublished") delete row.post;
      if (p.p_action==="remove_v2" && scenario==="changedTarget")
        return Response.json({...row,post:pageId+"_999"});
      return Response.json({...row,product:{name:"King Kota",price:25,description:"Chips",slug:"dinos",image}});
    }
    if (path==="facebook_page_server_context") return Response.json([{access_token:"private-user",selected_page_id:scenario==="switched"?"99":pageId}]);
    if (path==="accounts") b.data[0].id=pageId;
    if (path==="me") b.id=pageId;
    if (path==="permissions" && scenario==="missing") b.data[1].status="declined";
    if (path==="debug_token" && scenario==="expired") b.data.expires_at=1;
    if (path==="feed") {
      writes.push([o.method,[...o.body],o.headers.Authorization]);
      removed=false;
      if (scenario==="timeout") throw Error("private-user");
      if (scenario==="reject") return Response.json({error:{code:10}},{status:403});
      if (scenario==="500") return Response.json({error:{code:100}},{status:500});
      if (scenario==="photoOnly") return Response.json({id:"823"});
      post=pageId+"_"+(++sequence);
      if (scenario==="legacyResponse") return Response.json({id:"123",post_id:post});
      if (scenario==="idAndError") return Response.json({id:post,error:{code:10}},{status:403});
      if (scenario==="conflicting") return Response.json({id:post,post_id:pageId+"_999"});
      if (scenario==="negativeFeed") return Response.json({id:post,success:false});
      if (scenario==="missingId") return Response.json({success:true});
      if (scenario==="revoked") return Response.json({error:{code:190}},{status:400});
      if (scenario==="invalidJson") return new Response("invalid");
      return Response.json({id:scenario==="foreign"?"999_823":post});
    }
    if (path==="published_posts" && removed)
      return Response.json({data:scenario==="externalVisible"?[{id:post}]:[]});
    if (path==="posts" && removed) {
      if (scenario==="paged" && !calls.at(-1).url.includes("after="))
        return Response.json({data:[{id:pageId+"_411"}],paging:{next:"untrusted",cursors:{after:"opaque+cursor"}}});
      const listed=scenario==="contradiction";
      return Response.json({data:listed?[{id:post}]:[],paging:scenario==="incomplete"?{next:"private-next"}:{}});
    }
    if (path===post) {
      if (o.method==="DELETE") {
        writes.push([o.method,path]);
        if (scenario==="refused") return Response.json({error:{code:200}},{status:403});
        removed=true;
        if (scenario==="lostAck") throw Error();
        if (scenario==="noContent") return new Response(null,{status:204});
        if (scenario==="malformed") return Response.json({success:"true"});
        if (scenario==="negative") return Response.json({success:false});
        if (scenario==="serverError") return Response.json({success:true},{status:503});
        if (scenario==="mixed") return Response.json({success:true,error:{code:190}});
        return Response.json(scenario==="boolean" ? true : {success:true});
      }
      if (removed && scenario==="expiredRead") return Response.json({error:{code:190}},{status:400});
      if (removed && scenario!=="stillThere")
        return Response.json({error:{code:100,error_subcode:33,is_transient:scenario==="transient"}},{status:scenario==="upstreamFailure"?500:400});
      if (lag) { lag=false;return Response.json({},{status:503}); }
      return Response.json({id:post,is_published:scenario!=="draft",from:{id:scenario==="wrongPage"?"99":pageId}});
    }
  });
  async function call(action,extra={}) {
    const res=response();
    const body={businessId:business,itemId,pageId,version:row.version,
      action,format:row.format,digest:digestFor(row.format),postId:"forged",userId:"forged",...extra};
    if (viaVercel) {
      const route=require("../vercel.json").rewrites.find(r=>r.source==="/api/facebook/pages");
      assert.equal(route.destination,"/api/paystack?operation=facebook-pages");
      const req=require("node:stream").Readable.from([Buffer.from(JSON.stringify(body))]);
      Object.assign(req,{method:"POST",headers,query:{operation:"facebook-pages"}});
      await require("../api/paystack.js")(req,res);
    } else await permissionApi({method:"POST",headers,body},res);
    assert.doesNotMatch(JSON.stringify(res.body),/private-|access_token|test-secret|test-key|forged/);
    return res.body;
  }
  return {call,calls,writes,link,post,image,digestFor,externalDelete:()=>{removed=true;}};
}

test("manual publish, verified link, persistence, exact stored deletion, stale replay and republish",async t=>{
  const {call,writes,calls,link,post}=manualFixture(t);
  assert.equal((await call("publications")).published,false);
  const results=await Promise.all([call("publish"),call("publish")]);
  assert.equal(results.filter(r=>r.published).length,1);
  assert.deepEqual(writes,[["POST",[["link",link],["published","true"]],"Bearer private-page"]]);
  assert.deepEqual(calls.filter(c=>c.method==="POST" && c.url.startsWith("https://graph.facebook.com/")).map(c=>c.url),
    ["https://graph.facebook.com/v23.0/1420850784453881/feed"]);
  assert.equal(calls.find(c=>c.params.p_action==="record").params.p_post,post);
  const saved=await call("publications");
  assert.ok(saved.url.endsWith("/posts/823"));
  assert.equal((await call("publish")).error,"refresh_required");
  const removals=await Promise.all([call("remove"),call("remove")]);
  assert.equal(removals.filter(r=>r.phase==="unpublished").length,1);
  assert.deepEqual(writes.slice(1),[["DELETE",post]]);
  assert.equal((await call("publish",{version:"0"})).error,"refresh_required");
  const second=await call("publish");
  assert.equal(second.published,true);
  assert.ok(second.url.endsWith("/posts/824"));
  assert.deepEqual(writes[2],writes[0]);
  assert.deepEqual(calls.filter(c=>c.method==="POST" && c.url.startsWith("https://graph.facebook.com/")).map(c=>c.url),
    Array(2).fill("https://graph.facebook.com/v23.0/1420850784453881/feed"));
  // Both concurrent requests may ask for the first reservation. Only the
  // winner and the later republication may record a Graph write.
  assert.equal(calls.filter(c=>c.params.p_action==="record").length,2);
  assert.equal(calls.some(c=>c.params.p_action==="publish"),false);
  assert.equal((await call("publications")).url,second.url);
  assert.equal((await call("publish")).error,"refresh_required");
  assert.equal((await call("remove",{version:saved.version})).error,"refresh_required");
  assert.equal((await call("remove")).phase,"unpublished");
  assert.equal((await call("publications")).url,null);
  assert.equal(writes.length,4);
  assert.deepEqual(writes[3],["DELETE",saved.pageId+"_824"]);
});
test("older ledger cannot cause a fallback to photo publishing",async t=>{
  const {call,calls,writes}=manualFixture(t,"oldLedger");
  assert.equal((await call("publish")).error,"refresh_required");
  assert.equal((await call("publications")).published,false);
  assert.equal(calls.some(c=>c.params.p_action==="publish"),false);
  assert.deepEqual(writes,[]);
});
test("manual requests reject substituted business, item, Page or changed preview",async t=>{
  const {call,writes}=manualFixture(t);
  for (const extra of [{businessId},{pageId:"99"},{itemId:ownerId}])
    assert.equal((await call("publish",extra)).error,"listing_unavailable");
  assert.equal((await call("publish",{digest:"stale"})).error,"product_changed");
  assert.equal(writes.length,0);
});
for (const scenario of ["missing","expired","wrongOwner","switched"]) test("manual blocked: "+scenario,async t=>{
  const {call,writes}=manualFixture(t,scenario);
  assert.ok((await call("publish")).error);
  assert.equal(writes.length,0);
});
for (const scenario of ["timeout","500","photoOnly","legacyResponse","conflicting","negativeFeed","missingId","invalidJson","idAndError","foreign","draft","wrongPage"]) test("no blind retry: "+scenario,async t=>{
  const {call,writes}=manualFixture(t,scenario);
  await call("publish");
  assert.equal((await call("publications")).published,false);
  assert.equal((await call("publish")).error,"refresh_required");
  assert.equal((await call("remove")).error,"refresh_required");
  assert.equal(writes.length,1);
});
test("definitive refusal releases claim",async t=>{
  const {call}=manualFixture(t,"reject");
  assert.equal((await call("publish")).error,"meta_rejected");
  assert.equal((await call("publications")).phase,"unpublished");
});
test("post verification can recover without a second write",async t=>{
  const {call,writes}=manualFixture(t,"lag");
  assert.equal((await call("publish")).phase,"checking");
  assert.equal((await call("verifyPost")).published,true);
  assert.equal(writes.length,1);
});
for (const scenario of ["lostAck","noContent","malformed","negative","serverError","mixed"]) {
  test("ambiguous deletion never archives or retries: "+scenario,async t=>{
    const {call,writes,calls}=manualFixture(t,scenario);
    const before=await call("publish");
    assert.equal((await call("remove")).error,"outcome_unknown");
    const saved=await call("publications");
    assert.equal(saved.phase,"removing");
    assert.equal(saved.url,before.url);
    assert.equal((await call("publish")).error,"refresh_required");
    assert.equal((await call("remove")).error,"refresh_required");
    assert.ok(!calls.some(c=>c.path==="facebook_manual_confirm_absent" || c.params.p_action==="ack"));
    assert.equal(writes.length,2);
  });
}

test("definitive deletion refusal retains the existing published post",async t=>{
  const {call,writes}=manualFixture(t,"refused");
  const before=await call("publish");
  assert.equal((await call("remove")).error,"meta_rejected");
  const after=await call("publications");
  assert.equal(after.phase,"published");
  assert.equal(after.url,before.url);
  assert.equal(writes.length,2);
});

for (const scenario of ["boolean","stillThere","expiredRead","transient","incomplete","upstreamFailure","contradiction"]) {
  test("explicit DELETE success completes without a second Graph lookup: "+scenario,async t=>{
    const {call,calls,writes,post}=manualFixture(t,scenario);
    const saved=await call("publish");
    const result=await call("remove");
    assert.equal(result.phase,"unpublished");
    assert.equal(result.published,false);
    assert.equal(result.url,null);
    const after=calls.slice(calls.findIndex(c=>c.method==="DELETE")+1);
    assert.deepEqual(after.map(c=>c.params.p_action || c.path),["ack","facebook_manual_confirm_absent"]);
    assert.equal(after[1].params.p_post,post);
    assert.equal((await call("publications",{reconcile:true})).version,result.version);
    assert.deepEqual(writes.slice(1),[["DELETE",post]]);
    assert.notEqual((await call("publish")).url,saved.url);
  });
}

for (const action of ["publications","verifyPost"]) {
  test("saved King Kota acknowledgement finishes once after interrupted archive via "+action,async t=>{
    const {call,calls,writes}=manualFixture(t,"interrupted");
    const saved=await call("publish");
    assert.equal((await call("remove")).error,"refresh_required");
    const start=calls.length;
    const results=await Promise.all([call(action,{reconcile:true}),call(action,{reconcile:true})]);
    assert.equal(results.filter(r=>r.removal==="confirmed").length,1);
    assert.ok(!calls.slice(start).some(c=>c.url.startsWith("https://graph.facebook.com/")));
    assert.equal(writes.length,2);
    const result=await call("publications");
    assert.equal(result.phase,"unpublished");
    assert.equal(result.url,null);
    assert.notEqual((await call("publish")).url,saved.url);
    assert.equal((await call("remove",{version:saved.version})).error,"refresh_required");
    assert.equal(writes.length,3);
  });
}

test("archive guard refuses a changed grant and blocks republishing",async t=>{
  const {call,writes}=manualFixture(t,"changedGrant");
  await call("publish");
  assert.equal((await call("remove")).error,"refresh_required");
  assert.equal((await call("publications",{reconcile:true})).error,"refresh_required");
  assert.equal((await call("publish")).error,"refresh_required");
  assert.equal(writes.length,2);
});

for (const scenario of ["external","externalVisible","expiredRead","transient","incomplete","contradiction"]) {
  test("reconcile directly removed post only with complete evidence: "+scenario,async t=>{
    const {call,writes,externalDelete}=manualFixture(t,scenario);
    const before=await call("publish");
    externalDelete();
    const result=await call("publications",{reconcile:true});
    assert.equal(writes.length,1);
    assert.equal(result.published,scenario!=="external");
    assert.equal(result.url,result.published ? before.url : null);
    assert.equal((await call("publications")).version,result.version);
    if (result.published) assert.equal((await call("publish")).error,"refresh_required");
    else assert.notEqual((await call("publish")).url,before.url);
  });
}
test("external removal still checks all pages before clearing",async t=>{
  const {call,calls,externalDelete}=manualFixture(t,"paged");
  await call("publish");
  externalDelete();
  assert.equal((await call("publications",{reconcile:true})).phase,"unpublished");
  assert.ok(calls.some(c=>c.url.includes("after=opaque%2Bcursor")));
});

// Include the anonymous product page in the existing Facebook CI job.
test("Standard sends one original-photo link and trusted message, and survives removal and reload",async t=>{
  const {call,calls,writes,link,digestFor}=manualFixture(t);
  for (const format of [undefined,"invalid",["standard"]])
    assert.equal((await call("setFormat",{format})).error,"refresh_required");
  assert.equal((await call("publish",{format:undefined})).error,"refresh_required");
  const prior=await call("publications");
  const selected=await call("setFormat",{format:"standard"});
  assert.equal(selected.format,"standard");
  assert.equal((await call("publish",{version:prior.version})).error,"refresh_required");
  assert.equal((await call("publish",{digest:digestFor("premium")})).error,"product_changed");
  assert.equal(writes.length,0);
  const first=await call("publish",{caption:"forged",url:"https://example.invalid"});
  assert.ok(first.url.endsWith("/posts/823"));
  assert.equal((await call("setFormat",{format:"premium"})).error,"refresh_required");
  assert.equal((await call("publish",{format:"premium"})).error,"refresh_required");
  assert.equal((await call("remove")).format,"standard");
  assert.equal((await call("publications")).format,"standard");
  assert.ok((await call("publish")).url.endsWith("/posts/824"));
  assert.deepEqual(writes[0],["POST",[["link",link+"?format=standard"],["message","King Kota · R25.00\n\nChips"],["published","true"]],"Bearer private-page"]);
  assert.deepEqual(writes[2],writes[0]);
  assert.deepEqual(calls.filter(c=>c.method==="POST" && c.url.startsWith("https://graph.facebook.com/")).map(c=>c.url),
    Array(2).fill("https://graph.facebook.com/v23.0/1420850784453881/feed"));
});
test("ambiguous Standard feed ID prevents retries or switching to Premium",async t=>{
  const {call,writes}=manualFixture(t,"photoOnly");
  await call("setFormat",{format:"standard"});
  assert.equal((await call("publish")).error,"outcome_unknown");
  assert.equal((await call("publish")).error,"refresh_required");
  assert.equal((await call("setFormat",{format:"premium"})).error,"refresh_required");
  assert.equal(writes.length,1);
});
test("migrated Standard removal requires a current dashboard, format and version",async t=>{
  const {call,calls,writes,post}=manualFixture(t,"legacy");
  const current=await call("publications");
  assert.equal((await call("remove",{format:undefined})).error,"publisher_update_required");
  for (const extra of [{format:"premium"},{version:"stale"}])
    assert.equal((await call("remove",extra)).error,"refresh_required");
  assert.equal(writes.length,0);
  const removed=await call("remove",{version:current.version,format:"standard"});
  assert.equal(removed.published,false);
  assert.equal(removed.format,"standard");
  assert.deepEqual(calls.filter(c=>c.path==="facebook_manual_step" && c.params.p_action!=="status")
    .map(c=>c.params.p_action),["remove_v2","ack"]);
  assert.deepEqual(writes,[["DELETE",post]]);
  assert.equal((await call("remove",{version:current.version})).error,"refresh_required");
  assert.equal((await call("publish")).format,"standard");
  assert.equal((await call("publications")).published,true);
  assert.deepEqual(writes.map(w=>w[0]),["DELETE","POST"]);
});
test("Vercel raw requests use the same guarded removal for migrated photos",async t=>{
  const {call,calls,writes,post}=manualFixture(t,"legacy",true);
  const saved=await call("publications");
  assert.equal(saved.format,"standard");
  const result=await call("remove",{version:saved.version,format:saved.format});
  assert.equal(result.phase,"unpublished");
  assert.equal(result.format,"standard");
  assert.equal((await call("remove",{version:saved.version})).error,"refresh_required");
  assert.deepEqual(writes,[["DELETE",post]]);
  assert.equal(calls.filter(c=>c.params.p_action==="remove_v2").length,1);
  assert.equal(calls.some(c=>c.params.p_action==="remove"),false);
});
test("a mismatched removal reservation cannot delete a different post",async t=>{
  const {call,writes}=manualFixture(t,"changedTarget");
  await call("publish");
  assert.equal((await call("remove")).error,"outcome_unknown");
  assert.deepEqual(writes.map(w=>w[0]),["POST"]);
});
require("./facebook/product-share.cjs");

test("existing photo Page post survives refresh, archives by post ID and can republish as a link",async t=>{
  const {call,calls,writes,post,link}=manualFixture(t,"legacy");
  const saved=await call("publications",{reconcile:true});
  assert.equal(saved.published,true);
  assert.ok(saved.url.endsWith("/posts/823"));
  assert.equal((await call("publish")).error,"refresh_required");
  assert.equal((await call("remove")).phase,"unpublished");
  assert.equal(calls.find(c=>c.path==="facebook_manual_confirm_absent").params.p_post,post);
  assert.equal((await call("publications")).format,"standard");
  assert.equal((await call("setFormat",{format:"premium"})).format,"premium");
  assert.ok((await call("publish",{link:"https://example.invalid",message:"forged"})).url.endsWith("/posts/824"));
  assert.deepEqual(writes,[["DELETE",post],["POST",[["link",link],["published","true"]],"Bearer private-page"]]);
  assert.equal((await call("remove",{version:saved.version})).error,"refresh_required");
});

test("revoked authorization during a feed write returns a definite refusal",async t=>{
  const {call,writes}=manualFixture(t,"revoked");
  assert.equal((await call("publish")).error,"access_required");
  assert.equal((await call("publications")).phase,"unpublished");
  assert.equal(writes.length,1);
});

test("Vercel removal check inspects the exact migrated Standard post without reserving it",async t=>{
  const {call,calls,writes}=manualFixture(t,"legacy",true);
  const saved=await call("publications");
  assert.equal((await call("checkRemoval",{version:"stale"})).error,"version_changed");
  assert.equal((await call("checkRemoval",{format:"premium"})).error,"format_changed");
  assert.equal((await call("checkRemoval",{format:undefined})).error,"publisher_update_required");
  assert.deepEqual(await call("checkRemoval"),{...saved,removal:"checked"});
  assert.deepEqual(await call("publications"),saved);
  assert.deepEqual(writes,[]);
  assert.ok(calls.filter(c=>c.path==="facebook_manual_step").every(c=>c.params.p_action==="status"));
  assert.ok(!calls.some(c=>c.path==="facebook_manual_confirm_absent"));
});

test("removal check never archives a post missing from Facebook",async t=>{
  const {call,calls,writes,externalDelete}=manualFixture(t,"legacy");
  externalDelete();
  assert.equal((await call("checkRemoval")).error,"post_unverified");
  assert.equal((await call("publications")).phase,"published");
  assert.deepEqual(writes,[]);
  assert.ok(!calls.some(c=>c.path==="facebook_manual_confirm_absent"));
});

for (const [slug,business,pageId,type] of [
  ["dinos","ffb63b63-ecd0-4c34-8136-50af201c1f68","1420850784453881","product"],
  ["salon","11111111-aaaa-4000-8000-111111111111","1420850784453881","service"],
  ["other-shop","22222222-bbbb-4000-8000-222222222222","72345","product"]
]) test(slug+" manual posts use independent photos, formats, links and removal targets",async t=>{
  const rows=Array.from({length:7},(_,i)=>({
    item:"00000000-0000-4000-8000-00000000000"+i,version:"v"+i,phase:"unpublished",format:"premium",
    stamp:"fixture",eligible:true,post:null,product:{slug,item_type:type,name:"Drink "+i,price:10+i,description:"Cold "+i,
      media:["video.mp4",{url:"https://cypbjzbagezdelmemuhb.supabase.co/storage/v1/object/public/storenest-product-media/"+ownerId+"/"+business+"/"+i+".png"}]}
  }));
  const writes=[],archive=[];
  let seq=100;
  facebookFixture(t,(path,b,page,p,o)=>{
    if (path==="facebook_catalogue_status") return Response.json(rows.map(r=>({...r,page:pageId})));
    if (path==="facebook_manual_step" || path==="facebook_manual_confirm_absent") {
      const r=rows.find(x=>x.item===p.p_item);
      if (!r || p.p_business!==business || p.p_page!==pageId || p.p_owner!==ownerId) return Response.json(null);
      if (p.p_action==="status") return Response.json(r);
      if (r.version!==p.p_version || p.p_authorized!==r.stamp) return Response.json(null);
      if (path==="facebook_manual_confirm_absent") {
        assert.equal(r.phase,"deleted");
        assert.equal(p.p_post,r.post);
        archive.push(r.item);
        r.phase="unpublished"; r.post=null;
      } else if (p.p_action==="select_standard_v2") r.format="standard";
      else if (p.p_action==="publish_"+r.format+"_v2") r.phase="publishing";
      else if (p.p_action==="record") { r.phase="checking"; r.post=p.p_post; }
      else if (p.p_action==="verified") r.phase="published";
      else if (p.p_action==="remove_v2") r.phase="removing";
      else if (p.p_action==="ack") r.phase="deleted";
      else return Response.json(null);
      r.version="v"+(++seq);
      return Response.json(r);
    }
    if (path==="facebook_page_server_context") return Response.json([{access_token:"private-user",selected_page_id:pageId}]);
    if (path==="accounts") b.data[0].id=pageId;
    if (path==="me") b.id=pageId;
    if (path==="photos" || path==="feed") {
      writes.push([path,Object.fromEntries(o.body)]);
      const id=pageId+"_"+(++seq);
      return Response.json(path==="photos"?{post_id:id}:{id});
    }
    if (path.startsWith(pageId+"_")) {
      if (o.method==="DELETE") { writes.push(["DELETE",path]); return Response.json(true); }
      return Response.json({id:path,from:{id:pageId},is_published:true});
    }
  });
  async function call(action,r,extra={}) {
    const res=response();
    const values=r && [r.format,"/shop/"+slug+"/"+r.item+(r.format==="standard"?"?format=standard":""),r.product.name,"R"+r.product.price+".00",r.product.description,r.product.media[1].url];
    const body={action,businessId:business,pageId,itemId:r?.item,version:r?.version,format:r?.format,
      digest:r && require("node:crypto").createHash("sha256").update(JSON.stringify(values)).digest("hex"),...extra};
    await permissionApi({method:"POST",headers,body},res);
    return res.body;
  }
  const list=async()=> (await call("publications",null,{catalogue:true})).records;
  const [a,b]=rows;
  assert.equal((await list()).length,7);
  assert.ok((await list()).every(x=>!x.product && !x.stamp && !x.published));
  await call("setFormat",a,{format:"standard"});
  const results=await Promise.all([call("publish",a),call("publish",a),call("publish",b)]);
  assert.equal(results.filter(x=>x.published).length,2);
  assert.equal(writes.length,2);
  assert.ok(writes.every(([path])=>path==="feed"));
  const standard=writes.find(([,form])=>form.message)[1];
  assert.equal(standard.message,"Drink 0 · R10.00\n\nCold 0");
  assert.ok(standard.link.endsWith("/shop/"+slug+"/"+a.item+"?format=standard"));
  assert.ok(writes.some(([,form])=>form.link.endsWith("/shop/"+slug+"/"+b.item)));
  const saved=(await list())[1], target=a.post;
  assert.equal((await call("remove",a,{version:b.version})).error,"refresh_required");
  assert.equal((await call("remove",a)).published,false);
  assert.deepEqual(writes.at(-1),["DELETE",target]);
  assert.deepEqual(archive,[a.item]);
  assert.deepEqual((await list())[1],saved);
  assert.equal((await call("publish",a)).format,"standard");
  assert.notEqual(a.post,target);
  assert.equal((await list()).filter(x=>x.published).length,2);
  assert.deepEqual((await list())[1],saved);
  // Each remaining product requires its own explicit command and destination.
  for (const row of rows.slice(2)) {
    assert.equal((await call("publish",row)).itemId,row.item);
    assert.ok(writes.at(-1)[1].link.endsWith("/shop/"+slug+"/"+row.item));
  }
  const all=await list();
  assert.equal(all.filter(r=>r.published).length,7);
  assert.equal(new Set(all.map(r=>r.url)).size,7);
  assert.deepEqual(all[1],saved);
  assert.equal(writes.filter(([method])=>method==="DELETE").length,1);
});
