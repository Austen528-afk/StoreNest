"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const start = require("../server/facebook/oauth-start.cjs");
const callback = require("../server/facebook/oauth-callback.cjs");
const pages = require("../server/facebook/pages.cjs");
const host = "www.storenest.co.za";
const businessId = "00000000-0000-4000-8000-000000000001";
const owner = "00000000-0000-4000-8000-000000000002";
const headers = {host, origin:"https://"+host, authorization:"Bearer "+"a".repeat(30),"content-type":"application/json"};

function response(){
  return {headers:{},setHeader(k,v){this.headers[k]=v},status(s){this.code=s;return this},
    json(data){this.data=data},send(data){this.data=data}};
}
function fixture(t) {
  process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY="test-service";
  process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID="123456";
  const states=new Set(), accounts=new Map([["111","token-private-111"]]);
  const log=[];
  t.mock.method(global,"fetch",async (input,opts)=>{
    const url=new URL(input);
    const op=url.pathname.split("/").pop();
    log.push(op);
    const config={meta_app_id:"123456",meta_app_secret:"test-secret",oauth_redirect_url:"https://storenest-eight.vercel.app/api/facebook/oauth/callback"};
    const ok=data=>Response.json(data);
    if (url.hostname==="graph.facebook.com") {
      if(op==="access_token"){
        const form=new URLSearchParams(opts.body);
        return ok({access_token:"token-private-"+form.get("code"),redirect:form.get("redirect_uri")});
      }
      const id=opts.headers.Authorization.split("-").pop();
      if(op==="me") return ok({id,name:"Person "+id,access_token:"private"});
      if(op==="accounts"){
        const next=url.searchParams.get("after");
        return ok({data:[{id:id+(next?"2":"1"),name:"Page "+id,access_token:"private"}],
          paging:next?{}:{next:"https://untrusted.invalid",cursors:{after:"end"}}});
      }
    }
    const args=JSON.parse(opts.body||"{}");
    switch(op) {
      case "user":return ok({id:owner});
      case "facebook_oauth_begin":states.add(args.p_state_hash);return ok([config]);
      case "facebook_oauth_validate":return ok(states.has(args.p_state_hash));
      case "facebook_oauth_credentials":return ok([config]);
      case "facebook_owner_add":
        assert(states.delete(args.p_state_hash));
        if(accounts.has(args.p_fb_user_id)) return ok("duplicate");
        accounts.set(args.p_fb_user_id,args.p_access_token);
        return ok("added");
      case "facebook_owner_accounts":
        assert.equal(args.p_user_id,owner);
        assert.equal(args.p_business_id,businessId);
        return ok([...accounts].filter(([id])=>!args.p_account||args.p_account===id)
          .map(([account_id,access_token])=>({account_id,access_token})));
      default: throw Error("unexpected call "+op);
    }
  });
  async function begin(){
    const res=response();
    await start({method:"POST",headers,body:{businessId,addAccount:true}},res);
    assert.equal(res.code,200);
    const url=new URL(res.data.authorization_url);
    assert.equal(url.searchParams.get("redirect_uri"),"https://"+host+"/api/facebook/oauth/callback");
    assert.match(res.headers["Set-Cookie"],/\.add;.*HttpOnly; Secure; SameSite=Lax/);
    return {cookie:res.headers["Set-Cookie"].split(";")[0],state:url.searchParams.get("state")};
  }
  async function finish({cookie,state},code){
    const res=response();
    await callback({method:"GET",headers:{host,cookie},query:{state,code}},res);
    return res;
  }
  async function read(accountId){
    const res=response();
    await pages({method:"POST",headers,body:{businessId,action:accountId?"accountPages":"accounts",accountId,userId:businessId}},res);
    assert.doesNotMatch(JSON.stringify(res.data),/private|access_token/);
    return res;
  }
  return {begin,finish,read,accounts,log};
}
test("owner adds two identities without touching the publishing connection",async t=>{
  const {begin,finish,accounts,read,log}=fixture(t);
  const [a,b]=await Promise.all([begin(),begin()]);
  for (const r of await Promise.all([finish(a,"222"),finish(b,"333")])) assert.equal(r.code,303);
  assert.deepEqual((await read()).data.accounts,["111","222","333"]);
  for(const id of accounts.keys()){
    const {data}=await read(id);
    assert.equal(data.name,"Person "+id);
    assert.deepEqual(data.pages.map(p=>p.id),[id+"1",id+"2"]);
  }
  assert.equal((await read("444")).code,403);
  assert(!log.some(op=>["facebook_oauth_finish","facebook_page_server_select","facebook_server_disconnect"].includes(op)));
});
test("duplicates are reported, intent tampering and replay fail",async t=>{
  const {begin,finish,accounts,log}=fixture(t);
  const flow=await begin();
  assert.equal((await finish({...flow,cookie:flow.cookie.replace(".add","")},"111")).code,400);
  assert(!log.includes("access_token"));
  assert.match((await finish(flow,"111")).headers.Location,/duplicate/);
  assert.equal((await finish(flow,"222")).code,400);
  assert.deepEqual([...accounts.keys()],["111"]);
});
test("unapproved hosts, conflicting intent and crossed origins are rejected",async t=>{
  const {log}=fixture(t);
  for(const h of [{host:"invalid.test",origin:"https://invalid.test"},{host,origin:"https://invalid.test"}]){
    const r=response();
    await start({method:"POST",headers:{...headers,...h},body:{businessId,addAccount:true}},r);
    assert.equal(r.code,403);
  }
  const r=response();
  await start({method:"POST",headers,body:{businessId,addAccount:true,reauthorize:true}},r);
  assert.equal(r.code,400);
  assert.deepEqual(log,[]);
});
