"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {execFileSync} = require("node:child_process");
const origin = "https://storenest-test.netlify.app";
process.env.STORENEST_PUBLIC_ORIGIN = origin;
process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY = "synthetic-server-only";
process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID = "123456";
const {fixture,item,business} = require("./facebook/share-fixture.cjs");
const run = async (path,opts) => (await import("../netlify/functions/storenest.mjs")).default(new Request(origin+path,opts));
const post = body => ({method:"POST",headers:{"content-type":"application/json"},body});

test("Netlify static build pins the public host and excludes private files",t=>{
  const env = {STORENEST_PUBLIC_ORIGIN:origin,NETLIFY:"true",URL:origin,CONTEXT:"production"};
  const build = vars => execFileSync(process.execPath,["netlify/build.cjs","--test-output"],{env:vars,stdio:"pipe"});
  assert.throws(()=>build({...env,CONTEXT:"deploy-preview"}));
  assert.throws(()=>build({...env,STORENEST_PUBLIC_ORIGIN:origin+"/bad"}));
  const root=build(env).toString().trim();
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for (const path of ["server","api","node_modules","tests","supabase","netlify","vercel.json","payments/card-settlement-quote.cjs"])
    assert(!fs.existsSync(root+path));
  for (const path of ["index.html","storefront.html","business-owner.html","sw.js","icons/icon-192.png","payments/paystack-checkout-flow.js"])
    assert(fs.existsSync(root+path));
  for (const path of ["facebook-oauth.js","facebook-api-config.js","r2-media-display.js"])
    assert(fs.readFileSync(root+path,"utf8").includes(new URL(origin).hostname));
});

test("API routes cannot be selected via query or preview host",async()=>{
  const {default:handler}=await import("../netlify/functions/storenest.mjs");
  assert.equal((await handler(new Request("https://other.invalid/api/storefront-config"))).status,404);
  for(const path of ["/api/paystack?operation=facebook-pages","/api/r2-media-migration","/.netlify/functions/storenest","/api/facebook/oauth/callback?code=a&code=b"])
    assert.equal((await run(path)).status,404);
  const result=await run("/api/storefront-config?operation=facebook-pages");
  assert.equal(result.headers.get("x-content-type-options"),"nosniff");
  assert.equal((await result.json()).paystackEnabled,false);
  for(const r of require("../vercel.json").rewrites.filter(r=>r.source.startsWith("/api/paystack/")))
    assert.equal((await run(r.source,post("{}"))).status,503);
  assert.equal((await run("/api/r2-media-status")).status,200);
});

test("Netlify retains auth checks, body limits and secure OAuth cookie",async t=>{
  const path="/api/facebook/pages";
  assert.equal((await run(path,post("{}"))).status,401);
  assert.equal((await run(path,post("x".repeat(4097)))).status,413);
  const cb="/api/facebook/oauth/callback";
  const denied=await run(cb);
  assert.equal(denied.status,400);
  assert.match(denied.headers.get("set-cookie"),/Max-Age=0/);
  const opts=post(JSON.stringify({businessId:business}));
  opts.headers.authorization="Bearer "+"a".repeat(24);
  opts.headers["x-forwarded-host"]="malicious.invalid";
  let uri="https://storenest-eight.vercel.app"+cb;
  t.mock.method(global,"fetch",async u=>{
    assert(u.endsWith("/rpc/facebook_oauth_begin"));
    return Response.json([{meta_app_id:"123456",oauth_redirect_url:uri}]);
  });
  const start=await run("/api/facebook/oauth/start",opts);
  assert.match(start.headers.get("set-cookie"),/HttpOnly; Secure; SameSite=Lax/);
  const data=await start.json();
  assert.equal(new URL(data.authorization_url).searchParams.get("redirect_uri"),origin+cb);
  uri="https://malicious.invalid"+cb;
  assert.equal((await run("/api/facebook/oauth/start",opts)).status,503);
});

test("Public crawler URL and JPEG follow trusted origin, business and availability",async t=>{
  const f=fixture(t);
  const sharp=require("sharp");
  f.bytes=await sharp({create:{width:240,height:180,channels:3,background:"red"}}).jpeg().toBuffer();
  const path="/shop/dinos/"+item;
  const page=await run(path+"?item=other&operation=publish",{headers:{host:"malicious.invalid"}});
  const html=await page.text();
  assert(html.includes('content="'+origin+path+'"'));
  assert(html.includes(origin+"/storefront.html?slug=dinos&amp;item="+item));
  const image=new URL(html.match(/property="og:image" content="([^"]+)"/)[1]);
  assert.equal(image.origin,origin);
  const response=await run(image.pathname);
  assert.equal(response.headers.get("content-type"),"image/jpeg");
  assert.match(response.headers.get("cache-control"),/no-store/);
  const meta=await sharp(Buffer.from(await response.arrayBuffer())).metadata();
  assert.deepEqual([meta.width,meta.height],[1200,1200]);
  assert.equal((await run("/advert/dinos/"+item+"/preview?business="+item)).status,404);
  f.product.price++;
  assert.equal((await run(image.pathname)).status,404);
  f.store.is_published=false;
  assert.equal((await run(path)).status,404);
  f.rows=[];
  assert.equal((await run(image.pathname)).status,404);
});
