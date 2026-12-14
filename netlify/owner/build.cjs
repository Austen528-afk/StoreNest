"use strict";
// Produce a standalone manual release. The default Netlify build remains public-only.
const fs=require("node:fs"), path=require("node:path"), {execFileSync}=require("node:child_process");
const read=file=>fs.readFileSync(file,"utf8");
const sdk=fs.readFileSync(process.argv[2]);
if(require("node:crypto").createHash("sha256").update(sdk).digest("hex")!=="ee3be8de192b97cb1d73d1e95d6b82bb1f6b658c0f97c4ef757fc331996ed3d3")
  throw Error("Expected Supabase JS 2.118.0 UMD");
const source=read("business-owner.html");
function between(start,end){
  const a=source.indexOf(start), b=source.indexOf(end,a+start.length);
  if(a<0||b<0)throw Error("Missing owner component: "+start);
  return source.slice(a,b);
}
const login=between('<form class="auth-view" data-view="login"','</form>').split("\n").filter(l=>!l.includes("data-switch=")).join("\n");
let social=between('<section class="dashboard-section" data-section-view="social-media-platforms"','<article class="panel settings-panel social-config-card"');
social=social.slice(0,social.indexOf('<article id="fbPermissions"'))+social.slice(social.indexOf('<article id="fbProducts"'));
if(/<script|on\w+=["']|<iframe/i.test(login+social))throw Error("Unexpected active markup");
const auth=JSON.parse(between("let STORE_AUTH=",";").split("=")[1].replace(/(url|publishableKey):/g,'"$1":'));
if(auth.url!=="https://cypbjzbagezdelmemuhb.supabase.co"||!auth.publishableKey.startsWith("sb_publishable_"))throw Error("Public client settings required");
const out=execFileSync(process.execPath,["netlify/build.cjs","--test-output"],{encoding:"utf8"}).trim();
const write=(file,data)=>fs.writeFileSync(path.join(out,file),data);
write("sdk.js",sdk);
for(const file of ["facebook-pages.js","facebook-products.css"])write(file,read(file));
function once(text,from,to){
  if(text.split(from).length!==2)throw Error("Owner integration changed: "+from);
  return text.replace(from,to);
}
let products=once(read("facebook-products.js"),'action.onclick=()=>prepare(row,operation);','action.disabled=true;');
// This pilot has no private API. Never infer zero publications from a missing ledger.
function omit(start,end,replacement=""){
  const a=products.indexOf(start),b=products.indexOf(end,a+1);
  if(a<0||b<0)throw Error("Unexpected product module");
  products=products.slice(0,a)+replacement+products.slice(b);
}
omit("  const errors={","  let request, lastAd");
omit("      let status;","      render();",`      unavailable=true;
      products=Array.from(rows.values(),item=>({data:content(item)}));
`);
products=once(products,"Facebook status unavailable. Refresh products before posting.","Publication history is private. Preview is available.");
if(products.includes("/api/"))throw Error("Unexpected backend route");
write("facebook-products.js",products);
const helpers=[
 ["function normalizeCatalogMedia(","function itemMediaList("],
 ["function isProductVideo(","function validateProductMedia("],
 ["function fashionPriceValue(","function fashionSharedBasePriceValue("],
 ["function usesBookingPricing(","function ownerDecorSectionName("],
 ["function ownerItemPriceLabel(","function nextItemDisplayOrder("],
 ["function formatOrderMoney(","\n"]
].map(pair=>between(...pair)).join("\n");
write("owner.js",'const STORE_AUTH='+JSON.stringify({url:auth.url,publishableKey:auth.publishableKey})+';\n'+helpers+'\n'+read("netlify/owner/session.js"));
const css=[...source.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(m=>m[1]).join("\n");
write("owner.css",css+"\n"+read("netlify/owner/owner.css"));
write("business-owner.html",`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>StoreNest · DINOS owner</title>
<link rel="stylesheet" href="/theme.css"><link rel="stylesheet" href="/owner.css">
<link rel="stylesheet" href="/facebook-products.css"></head>
<body data-page-kind="owner"><div class="wrap" id="pilot">
<header class="top" id="storeNestTopBar">
${between('<a class="logo"','<div class="top-actions">')}
<div class="top-actions">
${between('<button class="theme-switch"','</nav>')}
<button type="button" class="button button-secondary" id="logoutButton" hidden>Sign out</button>
</div></header>
<main id="signIn">
<section class="intro" aria-label="Business owner introduction">
<div class="eyebrow">Business workspace</div>
${between('<h1>Your business.', '<p>Create a business account')}
<p>Sign in with your StoreNest business account to preview your Facebook advertisements.</p>
</section>
<section class="auth-shell" id="accountPanel">
${login.replace(/<p class="sub">.*?<\/p>/,'<p class="sub">DINOS · Facebook preview</p>')}
</form>
<p id="authStatus" role="status" aria-live="polite">Checking session…</p>
</section></main>
<div id="ownerWorkspace" hidden>
<div class="dashboard-head"><div><span class="eyebrow">Business workspace</span><h2 id="businessTitle"></h2></div><span>Read only</span></div>
<select id="businessSelect" hidden disabled aria-label="Current business"></select>
${social.replace(/<p id="fpNote">.*?<\/p>/,'<p id="fpNote">Preview only · Facebook changes and checkout are disabled.</p>')}</section></div></div>
<script src="/theme.js"></script><script src="/sdk.js"></script><script src="/facebook-pages.js"></script>
<script src="/facebook-products.js"></script><script src="/owner.js"></script></body></html>`);
const policy="default-src 'self'; base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'none'";
const ownerPolicy=policy+"; connect-src 'self' "+auth.url+"; img-src 'self' blob: data: "+auth.url+"";
write("_headers",`/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Content-Security-Policy: ${ownerPolicy}
  Cache-Control: no-store
`);
console.log(out);
