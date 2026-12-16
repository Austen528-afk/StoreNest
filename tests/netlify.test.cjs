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
const run = async (path,opts) => (await import("../netlify/isolated/storenest.mjs")).default(new Request(origin+path,opts));
const post = body => ({method:"POST",headers:{"content-type":"application/json"},body});

test("Isolated Netlify owner fixture pins the public host and excludes private files",t=>{
  const env = {NODE_ENV:"test",STORENEST_PUBLIC_ORIGIN:origin,NETLIFY:"true",URL:origin,CONTEXT:"production"};
  const build = vars => execFileSync(process.execPath,["netlify/isolated/build.cjs","--test-output"],{env:vars,stdio:"pipe"});
  assert.throws(()=>build({...env,CONTEXT:"deploy-preview"}));
  assert.throws(()=>build({...env,STORENEST_PUBLIC_ORIGIN:origin+"/bad"}));
  const root=build(env).toString().trim();
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for (const path of ["server","api","node_modules","tests","supabase","netlify","vercel.json","payments/card-settlement-quote.cjs"])
    assert(!fs.existsSync(root+path));
  for (const path of ["index.html","storefront.html","business-owner.html","sw.js","icons/icon-192.png","payments/paystack-checkout-flow.js"])
    assert(fs.existsSync(root+path));
  for (const file of ["index.html","storefront.html","publisher.html","basket.html","customer-account.html","business-owner.html","facebook-products.js","facebook-products.css","sw.js"]) {
    const original=fs.readFileSync(file,"utf8").replaceAll("storenest-eight.vercel.app",new URL(origin).hostname);
    assert.equal(fs.readFileSync(root+file,"utf8"),file==="business-owner.html"?original:fs.readFileSync(file,"utf8"));
  }
  assert.throws(()=>execFileSync(process.execPath,["netlify/app/build.cjs"],{env,stdio:"pipe"}));
  for (const path of ["facebook-oauth.js","facebook-api-config.js","r2-media-display.js"])
    assert(fs.readFileSync(root+path,"utf8").includes(new URL(origin).hostname));
});

test("API routes cannot be selected via query or preview host",async()=>{
  const {default:handler}=await import("../netlify/isolated/storenest.mjs");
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
  assert(html.includes(origin+"/storefront.html?slug=dinos&amp;adItem="+item));
  const standard=await (await run(path+"?format=standard")).text();
  assert(standard.includes('property="og:image" content="'+f.product.image_url+'"'));
  assert(standard.includes(origin+"/storefront.html?slug=dinos&amp;adItem="+item));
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

test("Archived public pilot has an exact public allowlist independent of credentials",t=>{
  const env={STORENEST_PUBLIC_ORIGIN:origin,NETLIFY:"true",CONTEXT:"production",URL:origin,
    STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY:"private-marker",PAYSTACK_SECRET_KEY:"private-marker"};
  const build=vars=>execFileSync(process.execPath,["netlify/build.cjs","--test-output"],{env:vars,stdio:"pipe"});
  assert.throws(()=>build({...env,CONTEXT:"deploy-preview"}));
  assert.throws(()=>build({...env,URL:"https://wrong.invalid"}));
  assert.throws(()=>execFileSync(process.execPath,["netlify/isolated/build.cjs"],{env,stdio:"pipe"}));
  const root=build(env).toString().trim();
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const files=fs.readdirSync(root,{recursive:true}).sort();
  assert.deepEqual(files,["index.html","storefront.html","catalog.css","catalog.js","sw.js","theme.css","theme.js",
    "icons","icons/icon-192.png","icons/icon-512.png","icons/icon-maskable.svg","icons/icon.svg"].sort());
  for(const file of files.filter(p=>p!=="icons")){
    assert(!fs.readFileSync(root+file).includes("private-marker"));
  }
  assert.deepEqual(fs.readdirSync("netlify/functions"),["storenest.mjs"]);
  const toml=fs.readFileSync("netlify.toml","utf8");
  assert.match(toml,/publish = "netlify-public"/);
  assert.match(toml,/functions = "netlify\/app\/functions"/);
  assert.match(toml,/ignore = "exit 0"/);
  assert.equal(require("../vercel.json").git.deploymentEnabled["feat/netlify-facebook-compat"],false);
});

test("Restricted adapter rejects owner, payment, cross-business and write routes before fetch",async t=>{
  const {default:handler,config}=await import("../netlify/functions/storenest.mjs");
  assert.deepEqual(config.path,["/shop/:slug/:item","/advert/:slug/:item/:art"]);
  const mock=t.mock.method(global,"fetch",async()=>{throw Error("Unexpected upstream request")});
  const id=require("../netlify/preview/items.json")[0];
  const path="/shop/dinos/"+id;
  for(const entry of [...require("../vercel.json").rewrites.filter(r=>r.source.startsWith("/api/")).map(r=>r.source),
    "/api/paystack?operation=facebook-pages","/shop/other/"+id,"/shop/dinos/"+item,
    "/advert/dinos/"+id+"/preview","/.netlify/functions/storenest","/api/r2-media-status","/business-owner.html"])
    assert.equal((await handler(new Request(origin+entry))).status,404,entry);
  for(const method of ["POST","PUT","PATCH","DELETE"])
    assert.equal((await handler(new Request(origin+path,{method}))).status,404);
  assert.equal((await handler(new Request("https://other.invalid"+path))).status,404);
  assert.equal(mock.mock.callCount(),0);
});

test("Seven public routes use fresh scoped metadata and never forward browser credentials",async t=>{
  const {default:handler}=await import("../netlify/functions/storenest.mjs");
  const f=fixture(t);
  for(const id of require("../netlify/preview/items.json")){
    f.product.id=id;
    const path="/shop/dinos/"+id;
    const page=await handler(new Request(origin+path+"?operation=publish&item=wrong",
      {headers:{authorization:"Bearer private-marker",cookie:"private-marker"}}));
    assert.equal(page.status,200);
    assert.match(page.headers.get("cache-control"),/no-store/);
    const html=await page.text();
    assert(html.includes(origin+path)&&html.includes(origin+"/advert/dinos/"+id+"/"));
    assert(!html.includes("private-marker"));
    assert(!JSON.stringify(f.calls).includes("private-marker"));
  }
  const url=origin+"/shop/dinos/"+f.product.id;
  f.product.is_available=false;
  assert.equal((await handler(new Request(url))).status,404);
  f.product.is_available=true;
  f.store.is_published=false;
  assert.equal((await handler(new Request(url))).status,404);
  f.rows=[];
  assert.equal((await handler(new Request(url))).status,404);
});

test("Full release entry stays closed until production release and uses the same routes",async t=>{
  const {default:entry}=await import("../netlify/app/functions/storenest.mjs");
  const call=()=>entry(new Request(origin+"/api/storefront-config"));
  const previous={...process.env};
  t.after(()=>{process.env=previous;});
  process.env.CONTEXT="deploy-preview";
  process.env.STORENEST_RELEASE="main";
  assert.equal((await call()).status,404);
  process.env.CONTEXT="production";
  delete process.env.STORENEST_RELEASE;
  assert.equal((await call()).status,404);
  process.env.STORENEST_RELEASE="main";
  assert.equal((await (await call()).json()).paystackEnabled,false);
});
