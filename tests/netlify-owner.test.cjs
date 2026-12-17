"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const origin="https://storenest-test.netlify.app";
process.env.STORENEST_PUBLIC_ORIGIN=origin;
process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY="synthetic-service";
process.env.STORENEST_SUPABASE_URL="https://cypbjzbagezdelmemuhb.supabase.co";
const businessId="ffb63b63-ecd0-4c34-8136-50af201c1f68",page="1420850784453881";
const owner="10000000-0000-4000-8000-000000000001";
const handler=import("../netlify/owner/functions/storenest.mjs");
async function call(body,opts={},path="/api/facebook/pages"){
  return (await handler).default(new Request(origin+path,{method:"POST",body:JSON.stringify(body),
    headers:{origin,authorization:"Bearer "+"x".repeat(40),"content-type":"application/json",...opts}}));
}
test("Owner pilot rejects all writes, extra fields, aliases and payment routes before fetch",async t=>{
  const spy=t.mock.method(global,"fetch",()=>{throw Error()});
  const read={businessId,action:"profile"};
  for(const action of ["profile","permissions","publications","list","select","disconnect","start","publish","remove","verifyPost"])
    assert.equal((await call({businessId,action})).status,404);
  for(const body of [{...read,businessId:owner},{...read,reconcile:true},{...read,action:["profile"]}])
    assert.equal((await call(body)).status,404);
  assert.equal((await call(read,{authorization:""})).status,404);
  assert.equal((await call(read,{origin:"https://wrong.invalid"})).status,404);
  for(const path of ["/api/facebook/oauth/start","/api/facebook/oauth/callback","/.netlify/functions/storenest",
    ...require("../vercel.json").rewrites.filter(r=>r.source.startsWith("/api/paystack")).map(r=>r.source),
    "/api/ozow","/api/payshap","/api/eft","/api/checkout","/api/admin"])
    assert.equal((await call(read,{},path)).status,404);
  assert.equal(spy.mock.callCount(),0);
});
test("Only anonymous public shopping and advertisement routes are packaged",async()=>{
  assert.deepEqual((await handler).config.path,["/shop/:slug/:item","/advert/:slug/:item/:art"]);
  const fs=require("node:fs");
  const source=fs.readFileSync("netlify/owner/functions/storenest.mjs","utf8");
  assert.doesNotMatch(source,/SERVICE_ROLE|server\/facebook\/(pages|manual|permissions)|graph\.facebook|oauth/);
});

// Keep testing the legacy server adapter independently. It is absent from the pilot.
async function legacy(body){
  const headers={};
  const res={setHeader(k,v){headers[k]=v},status(status){this.code=status;return this},json(payload){
    return Response.json(payload,{status:this.code,headers});
  }};
  return require("../server/facebook/pages.cjs")({method:"POST",headers:{"content-type":"application/json",
    authorization:"Bearer "+"x".repeat(40)},body},res,page);
}
test("Revoked owner, missing ownership and changed Page are denied before Graph access",async t=>{
  let user=null,context=[];
  const calls=[];
  t.mock.method(global,"fetch",async url=>{
    calls.push(new URL(url).hostname);
    return url.endsWith("/user")?Response.json(user,{status:user?200:401}):Response.json(context);
  });
  const read={businessId,action:"profile"};
  assert.equal((await legacy(read)).status,401);
  user={id:owner};
  assert.equal((await legacy(read)).status,403);
  context=[{access_token:"fixture",selected_page_id:"987"}];
  assert.equal((await legacy(read)).status,403);
  assert(!calls.includes("graph.facebook.com"));
});
test("Page and profile reads return display fields only, limited to the saved pilot Page",async t=>{
  t.mock.method(global,"fetch",async (url,opts)=>{
    if(url.endsWith("/user"))return Response.json({id:owner});
    if(url.endsWith("/facebook_page_server_context")){
      assert.deepEqual(JSON.parse(opts.body),{p_business_id:businessId,p_user_id:owner});
      return Response.json([{access_token:"fixture",selected_page_id:page}]);
    }
    assert.equal(opts.method??"GET","GET");
    const profile={id:page,name:"StoreNest",access_token:"fixture"};
    return Response.json(url.includes("/accounts")?{data:[profile,{id:"123",name:"Other"}]}:profile);
  });
  const profile=await legacy({businessId,action:"profile"});
  assert.match(profile.headers.get("cache-control"),/no-store/);
  assert.deepEqual(await profile.json(),{name:"StoreNest"});
  assert.deepEqual(await (await legacy({businessId,action:"list"})).json(),{selectedPageId:page,pages:[{id:page,name:"StoreNest"}]});
});
test("Deleted publication stays pending in the pilot without reconciliation or a second RPC",async t=>{
  const actions=[];
  t.mock.method(global,"fetch",async (url,opts)=>{
    if(url.endsWith("/user"))return Response.json({id:owner});
    actions.push([new URL(url).pathname,JSON.parse(opts.body).p_action]);
    return Response.json({phase:"deleted",post:page+"_123",version:"1"});
  });
  const r=await legacy({action:"publications",businessId,pageId:page,itemId:"8921b7dc-fa38-4a76-a2a9-ce12e2531bb9"});
  assert.equal((await r.json()).phase,"deleted");
  assert.deepEqual(actions,[["/rest/v1/rpc/facebook_manual_step","status"]]);
});
