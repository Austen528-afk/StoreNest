"use strict";
// Real Chromium component smoke test: no app backend, DB connection or payment requests.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
(async () => {
  const browser = await chromium.launch({headless:true});
  const css=fs.readFileSync(path.join(__dirname,"..","payment-selection.css"),"utf8");
  try {
    for(const viewport of [{width:1280,height:800},{width:390,height:844},{width:320,height:700}]) {
      const page=await browser.newPage({viewport});
      await page.route("**/*",route=>route.abort());
      await page.setContent('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;padding:12px;max-width:100%;box-sizing:border-box"><form id="checkoutForm"><storenest-payment-selection></storenest-payment-selection></form></body></html>');
      await page.addStyleTag({content:css});
      await page.addScriptTag({path:path.join(__dirname,"..","payment-selection.js")});
      const selector=page.locator("storenest-payment-selection");
      assert.equal(await selector.locator('[name="payment_method"]:checked').inputValue(),"pay_on_collection");
      assert.equal(await selector.locator(".payment-online-section").isVisible(),false);
      await selector.locator('[value="online"]').check();
      assert.equal(await selector.locator(".payment-online-section").isVisible(),true);
      assert.equal(await selector.locator('[name="checkout_provider"]').count(),2);
      assert.equal(await selector.locator('[name="checkout_provider"][value="Paystack"]').count(),0);
      assert.equal(await selector.locator('[name="checkout_provider"][value="Ozow"]').count(),0);
      assert.equal(await selector.locator('button').innerText(),"Continue with EFT");
      await page.evaluate(()=>{window.__paystackEvents=0;document.querySelector("#checkoutForm").addEventListener("storenest:paystack-checkout",()=>window.__paystackEvents++);});
      await selector.locator('button').click();
      assert.equal(await page.evaluate(()=>window.__paystackEvents),0,"EFT must not initiate Paystack");
      await selector.locator('[name="checkout_provider"][value="PayShap"]').check();
      assert.equal(await selector.locator('button').innerText(),"Continue with PayShap");
      await selector.locator('button').click();
      assert.equal(await page.evaluate(()=>window.__paystackEvents),0,"PayShap cannot initiate Paystack event");
      assert.match(await selector.locator('[role="status"]').innerText(),/PayShap payments are not available yet/);
      const overflows=await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth);
      assert.equal(overflows,false,"Unexpected mobile horizontal overflow");
      await selector.locator('[value="pay_on_collection"]').check();
      assert.equal(await selector.locator(".payment-online-section").isVisible(),false);
      await page.close();
      console.log("PASS checkout provider selection at "+viewport.width+"px");
    }
    const booking=await browser.newPage();
    await booking.setContent('<form><storenest-payment-selection booking></storenest-payment-selection></form>');
    await booking.addStyleTag({content:css});
    await booking.addScriptTag({path:path.join(__dirname,"..","payment-selection.js")});
    await booking.locator('[value="online"]').check();
    await booking.locator('button').click();
    assert.match(await booking.locator('[role="status"]').innerText(),/EFT payments are not available yet/);
    await booking.close();
    console.log("PASS booking payment selector remains non-operational for online payments");
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
