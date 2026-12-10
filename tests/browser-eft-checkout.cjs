"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { chromium } = require("playwright");

// Exercise the checked-in selector, form, validation, submission and receipt
// handlers. Only the signed-in customer, basket and database transport are fixtures.
const source = fs.readFileSync("storefront.html","utf8");
function section(start,end) {
  const first = source.indexOf(start), last = source.indexOf(end,first);
  assert.ok(first >= 0 && last > first);
  return source.slice(first,last);
}
const markup = section('<form id="checkoutForm"','<section id="checkoutSuccessView"');
const handlers = section("function validateCheckoutContact", "function openCart()")
  + section("async function openCheckoutPaymentStep", '$("checkoutForm").addEventListener("submit"');
const selector = fs.readFileSync("payment-selection.js","utf8");
const user = {id:"test-customer",phone:"0000000000"};
const receipt = {reference:"SN0123456789ABCD",status:"pending",currency:"ZAR",amount_cents:5000,
  expires_at:"2030-01-01T00:00:00Z",account:{bank_name:"Test bank",account_holder:"Test holder",
  account_number:"TEST ONLY",branch_code:"TEST"}};

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror",e=>errors.push(e.message));
    await page.route("**/*",route=>route.fulfill({contentType:"text/html",body:markup+
      '<div id="checkoutSuccessView"></div><div id="cartTitle"></div><div id="cartReviewView"></div>'}));
    async function mount() {
      await page.addScriptTag({content:selector});
      await page.evaluate(user => {
        window.$ = id=>document.getElementById(id);
        window.money = amount=>"R"+amount.toFixed(2);
        window.checkoutVerifiedUser=user;
        window.checkoutVerifiedProfile={profile_name:"Test Customer"};
        window.StoreNestCustomerAuth={getProfile:async()=>window.checkoutVerifiedProfile};
        window.storefrontClient={auth:{getUser:async()=>({data:{user}})},rpc:async(name,args)=>{
          window.request={name,args};
          return new Promise(resolve=>{window.finishRequest=resolve;});
        }};
        window.activePublicBusiness={id:"first"};
        window.globalCheckoutRows=["first","second"].map(businessId=>({businessId,itemId:"item",quantity:1,cartKey:"key",unitPrice:1}));
        $("checkoutForm").hidden=false;
        $("checkoutContactFields").hidden=false;
        $("checkoutForm").elements.contact_phone.value="0000000000";
      },user);
      await page.addScriptTag({content:handlers});
      await page.locator('[value="online"]').check();
      await page.locator(".payment-eft-button").click();
      await page.waitForFunction(()=>Boolean(window.finishRequest));
      assert.equal(await page.locator("#checkoutPaymentDetails").innerText(),"");
      assert.equal(await page.locator("#checkoutPaymentTotal").innerText(),"—");
      return page.evaluate(()=>window.request);
    }
    await page.goto("https://checkout.test/");
    const first=await mount();
    assert.equal(first.name,"open_expected_eft_checkout");
    assert.equal(first.args.p_groups.length,2);
    assert.equal(first.args.p_groups[0].items[0].unitPrice,undefined);
    await page.evaluate(data=>window.finishRequest({data}),receipt);
    await page.getByText(receipt.reference,{exact:true}).waitFor();
    assert.equal(await page.locator("#checkoutPaymentTotal").innerText(),"R50.00");
    assert.match(await page.locator("#checkoutPaymentIntro").innerText(),/Awaiting payment/);
    await page.reload();
    assert.deepEqual(await mount(),first);
    await page.evaluate(data=>window.finishRequest({data}),receipt);
    await page.getByText(receipt.reference,{exact:true}).waitFor();
    await page.reload();
    await mount();
    await page.evaluate(()=>window.finishRequest({error:{message:"unavailable"}}));
    await page.getByText("Payment instructions unavailable.").waitFor();
    assert.doesNotMatch(await page.locator("#checkoutPaymentDetails").innerText(),/TEST ONLY|SN0123/);
    assert.deepEqual(errors,[]);
    console.log("PASS browser checkout, refresh, retry, committed amount and missing account");
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
