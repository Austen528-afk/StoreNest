"use strict";
// Deployed Preview browser smoke tests. No credential sign-in, database mutation,
// or payment requests. Only GETs to the Preview origin are allowed.
const assert=require("node:assert/strict");
const {chromium}=require("playwright");
const base="https://storenest-r1abzm6y7-emmanuelmatome528-3754.vercel.app";
const allowed=new URL(base);
(async()=>{
 const browser=await chromium.launch({headless:true});
 try {
  for (const width of [1280,390]) {
   const ctx=await browser.newContext({viewport:{width,height:844},serviceWorkers:"block"});
   const blocked=[];
   await ctx.route("**/*",route=>{
    const req=route.request(), u=new URL(req.url());
    if(u.origin!==allowed.origin||!["GET","HEAD"].includes(req.method())||u.pathname.startsWith("/api/paystack/")){
      blocked.push(req.method()+" "+u.origin+u.pathname);
      return route.abort();
    }
    return route.continue();
   });
   await ctx.addInitScript(()=>{
    window.__authClientUrls=[];
    window.supabase={createClient(url,key,options){
      window.__authClientUrls.push(url);
      return {supabaseUrl:url,auth:{
        getUser:async()=>({data:{user:null},error:null}),
        getSession:async()=>({data:{session:null},error:null}),
        onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}),
        signOut:async()=>({error:null})
      }};
    }};
   });
   const page=await ctx.newPage();
   const errors=[];
   page.on("pageerror",e=>errors.push(String(e)));
   const nav=await page.goto(base+"/storefront.html",{waitUntil:"domcontentloaded",timeout:45000});
   assert.equal(nav?.status(),200,"Live storefront HTML response");
   await page.locator("storenest-payment-selection").waitFor({state:"attached",timeout:12000});
   await page.evaluate(()=>{for(let el=document.querySelector("storenest-payment-selection");el;el=el.parentElement){el.hidden=false;el.style.display="block"}});
   assert.equal(await page.locator('[name="payment_method"]:checked').inputValue(),"pay_on_collection");
   await page.locator('[name="payment_method"][value="online"]').check();
   assert.equal(await page.locator('[name="checkout_provider"]').count(),2);
   await page.locator('[name="checkout_provider"][value="Ozow"]').check();
   assert.equal(await page.locator(".payment-online-continue").innerText(),"Continue with Ozow");
   await page.locator('[name="checkout_provider"][value="Paystack"]').check();
   assert.equal(await page.locator(".payment-online-continue").innerText(),"Continue with Paystack");
   const auth=await page.evaluate(async()=>{
     const client=await window.StoreNestCustomerAuth.getClient();
     return {url:client.supabaseUrl,recorded:window.__authClientUrls.slice()};
   });
   assert.equal(auth.url,"https://dkslrhxristaoenngegx.supabase.co","Customer authentication must use DEMO S");
   assert(auth.recorded.length>0&&auth.recorded.every(u=>u===auth.url),"Customer auth must not initialize production client");
   console.log("PASS deployed storefront "+width+"px selector and DEMO S customer auth");
   await page.close();
   const owner=await ctx.newPage();
   const ownerRes=await owner.goto(base+"/business-owner.html",{waitUntil:"domcontentloaded",timeout:45000});
   assert.equal(ownerRes?.status(),200,"Live dashboard HTML response");
   const ownerResult=await owner.evaluate(async()=>{
     const client=await window.loadAuth();
     return {url:client.supabaseUrl,recorded:window.__authClientUrls.slice(),hasOrders:!!document.getElementById("ownerOrdersList"),hasPinControlSource:document.documentElement.innerHTML.includes("data-verify-collection-pin"),hasBookingSection:document.documentElement.innerHTML.includes("Bookings")};
   });
   assert.equal(ownerResult.url,"https://dkslrhxristaoenngegx.supabase.co","Owner auth must use DEMO S");
   assert(ownerResult.recorded.length>0&&ownerResult.recorded.every(u=>u===ownerResult.url),"Owner must not initialize production client");
   assert(ownerResult.hasOrders&&ownerResult.hasPinControlSource&&ownerResult.hasBookingSection,"Dashboard controls must be in deployed page");
   console.log("PASS deployed dashboard "+width+"px structure and DEMO S owner auth");
   assert.equal(blocked.filter(x=>x.includes("/api/paystack/")).length,0,"Unexpected Paystack payment request attempted");
   console.log("PASS no payment endpoint requests allowed in deployed smoke test");
   await ctx.close();
  }
 } finally {await browser.close();}
})().catch(e=>{console.error(String(e));process.exitCode=1});
