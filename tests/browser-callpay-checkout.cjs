"use strict";
// Reuse StoreNest's intercepted checkout and real basket renderer. No backend.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { setup, snapshot } = require("./browser-payshap-checkout.cjs");
const { createExpectation, createReceiver } = require("../server/callpay/eftsecure.cjs");
const fixture = "http://127.0.0.1:8400/__tests__/callpay-checkout.html";
const option = ".payment-callpay-button";
const start = ".callpay-details button";

async function check(browser, width, height, synthetic) {
  const url = synthetic ? fixture : "https://store.example.invalid/storefront.html?callpay=live";
  const {page, errors} = await setup(browser, width, height, url);
  const customer = width === 320 ? "alice" : "bob";
  const businessId = width === 390 ? "storeA" : "storeB";
  const amountCents = width === 320 ? 5900 : 24950;
  const total = "R" + (amountCents / 100).toFixed(2);
  await page.evaluate(({businessId, amountCents}) => {
    activePublicBusiness.name = businessId === "storeA" ? "Demo Market" : "Sample Shop";
    if (amountCents === 5900) {
      availableItems[0].name = "Notebook";
      cart.get("one").unitPrice = 29.50;
    }
    renderCheckoutSummary();
  }, {businessId, amountCents});
  const records = [];
  let attempts = 0;
  // This binding owns the fixture identity and price. The browser only sends display text.
  await page.exposeFunction("simulateCallpay", async displayed => {
    attempts++;
    if (displayed !== total) return "rejected";
    const expected = createExpectation({businessId, kind:"order", payableId:customer+"-basket",
      amountCents, accountKey:"fixture"});
    const receive = createReceiver({
      verifyAndLookup: async token => token === "fixture-only" ?
        {...expected, transactionId:"demo-"+width, status:"success"} : null,
      findExpectation: async ref => ref === expected.reference ? expected : null,
      claimOnce: record => { records.push(record); return "recorded"; }
    });
    return receive("fixture-only");
  });
  const before = await snapshot(page);
  assert.equal(before.total,total);
  await page.click(option);
  assert.equal(await page.innerText(".callpay-details strong"),total);
  assert(await page.isDisabled("#placeOrderButton"));
  assert.equal(await page.isEnabled(start),synthetic);
  assert(await page.evaluate(() => ["#checkoutForm",".callpay-option",".callpay-details"]
    .every(s => {const el=document.querySelector(s);return el.scrollWidth<=el.clientWidth+1 &&
      el.getBoundingClientRect().right<=innerWidth+1;})));
  if (!synthetic && process.env.CALLPAY_SCREENSHOTS) {
    await page.evaluate(() => {
      const form = document.querySelector("#checkoutForm");
      form.scrollTop = form.scrollHeight - form.clientHeight - (innerWidth === 320 ? 12 : 0);
    });
    await page.screenshot({path:"Callpay-"+width+".png"});
  }
  await page.evaluate(() => window.dispatchEvent(new MessageEvent("message",{data:{paid:true}})));
  if (synthetic) {
    await page.click(start);
    await page.waitForSelector(".callpay-details small:text('Simulation complete')");
    assert(await page.isDisabled(start));
    assert.deepEqual(records.map(r=>[r.businessId,r.payableId,r.amountCents,r.settlement,r.distribution]),
      [[businessId,customer+"-basket",amountCents,"unverified","not_started"]]);
  } else {
    // Tampering with disabled markup cannot install a live handler.
    await page.evaluate(selector=>{const b=document.querySelector(selector);b.disabled=false;b.click()},start);
    assert.equal(records.length,0);
  }
  assert.equal(attempts,synthetic?1:0);
  assert.deepEqual(await snapshot(page),before);
  await page.click(".payment-payshap-button");
  assert(await page.isHidden(".callpay-details"));
  await page.click(option);
  await page.click(".payment-ozow-button");
  assert.equal(await page.getAttribute("#checkoutPaymentStep","data-method"),"Ozow");
  await page.click("#checkoutPaymentBack");
  await page.click(option);
  await page.evaluate(()=>document.querySelector("#checkoutSubmitTotal").textContent="R1.00");
  await page.waitForSelector(".callpay-details",{state:"hidden"});
  await page.click(option);
  assert(await page.isDisabled(start));
  assert.equal(await page.innerText(".callpay-details strong"),"Unavailable");
  if (synthetic) {
    await page.evaluate(()=>document.querySelector("#checkoutTotal").textContent="R1.00");
    await page.waitForSelector(".callpay-details",{state:"hidden"});
    await page.click(option);
    await page.click(start);
    await page.waitForSelector(".callpay-details small:text('Simulation failed')");
    assert.equal(records.length,1);
  }
  await page.check('[value="pay_on_collection"]');
  assert(await page.isHidden(".payment-online-section"));
  assert(await page.isEnabled("#placeOrderButton"));
  assert.deepEqual((await snapshot(page)).submissions,[]);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log("PASS",width,synthetic?"simulation":"live disabled",total);
}

(async()=>{
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    for (const [w,h] of [[1440,900],[390,844],[320,640]])
      for (const synthetic of [false,true]) await check(browser,w,h,synthetic);
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1});
