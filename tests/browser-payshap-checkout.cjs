"use strict";
// Playwright intercepts the entire page. No server, production scripts or account required.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const read = name => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
const source = read("storefront.html");
function between(start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i + start.length);
  assert(i >= 0 && j > i, start);
  return source.slice(i, j);
}
const fixture = "/__tests__/payshap-checkout.html";
const local = "http://127.0.0.1:8400" + fixture;
const markup = between('<div class="cart-backdrop"', '<section id="checkoutSuccessView"') +
  '<section id="checkoutSuccessView" hidden></section></aside></div>';
const html = '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">' +
  between("<style>", "</style>") + read("payment-selection.css") + "</style><body>" + markup;
// Exercise the storefront renderer and payment handlers with synthetic dependencies only.
const host = `
const $ = id => document.getElementById(id);
const cart = new Map([["one",{quantity:2,unitPrice:124.75,itemId:1,summary:[]}]]);
const availableItems = [{id:1,name:"Canvas tote"}];
const globalCheckoutRows = [], activePublicBusiness = {name:"Demo Market"};
const calls = [];
const storefrontClient = {rpc:async name => {calls.push(name);return {data:null}}};
const submissions = [];
function submitCheckout(e,provider){e.preventDefault();submissions.push(provider || "collection")}
` + between("function esc(value)", "\n") + "\n" + between("function money(v)", "\n") +
  between("function renderCheckoutSummary()", "function showBasketReview()") +
  between("function updateCheckoutPaymentNotice()", "function validateCheckoutContact") +
  between("async function openCheckoutPaymentStep", '$("checkoutAuthMethod").addEventListener("change",updateCheckoutAuthMethod)');
async function setup(browser, width, height, url, booking = false) {
  const page = await browser.newPage({viewport:{width,height},isMobile:width<500,hasTouch:width<500});
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if(message.type()==="error") errors.push(message.text()); });
  await page.route("**/*", route => {
    if (route.request().url() === url && route.request().isNavigationRequest())
      return route.fulfill({contentType:"text/html; charset=utf-8",body:html});
    errors.push(route.request().url());
    return route.abort();
  });
  await page.goto(url);
  await page.evaluate(booking => {
    const form = document.querySelector("#checkoutForm");
    form.hidden = document.querySelector("#cartBackdrop").hidden = false;
    document.querySelector("#cartReviewView").hidden = true;
    document.querySelector("#cartTitle").textContent = "Checkout";
    form.setAttribute("data-synthetic-checkout","");
    form.insertAdjacentHTML("afterbegin",'<input type="hidden" name="fulfilment" value="collection">');
    form.elements.customer_name.value = "Demo customer";
    form.elements.contact_phone.value = "TEST";
    form.elements.contact_email.value = "example@example.invalid";
    if (booking) {
      form.querySelector("storenest-payment-selection").setAttribute("booking","");
      form.insertAdjacentHTML("afterbegin",'<input name="slot" value="Friday 10am" readonly>');
    }
  },booking);
  await page.addScriptTag({content:read("payment-selection.js")});
  await page.addScriptTag({content:host + '\nrenderCheckoutSummary();'});
  assert.deepEqual(errors,[]);
  await page.check('[value="online"]');
  return {page,errors};
}
const snapshot = page => page.evaluate(() => ({
  form:Array.from(new FormData($("checkoutForm"))), cart:[...cart],
  summary:$("checkoutSummary").innerHTML, total:$("checkoutTotal").textContent,
  collection:$("checkoutStoreName").textContent, calls, submissions,
  success:$("checkoutSuccessView").hidden, storage:[localStorage.length,sessionStorage.length]
}));
const button = ".payment-payshap-button";
async function check(browser,width,height,booking) {
  const {page,errors} = await setup(browser,width,height,local,booking);
  assert.equal(await page.locator(button).count(),1);
  if(width===320) await page.evaluate(() => {
    document.querySelector('[name="fulfilment"]').value="delivery";
  });
  const before = await snapshot(page);
  await page.click(button);
  const dialog = page.locator("dialog.sn-payshap");
  assert(await dialog.isVisible());
  assert.equal(await dialog.locator(".ps-total strong").innerText(),"R249.50");
  assert.match(await dialog.innerText(),/2 × Canvas tote/);
  assert.match(await dialog.innerText(),/Cannot receive funds/);
  assert.match(await dialog.innerText(),/DEMO ONLY · DO NOT PAY/);
  assert.equal(await dialog.locator("li").count(),7);
  assert.equal(await dialog.locator("input,a,form,iframe").count(),0);
  assert.equal(await dialog.locator("button").count(),2);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("pageshow"));
    window.dispatchEvent(new CustomEvent("message",{detail:{paid:true}}));
  });
  assert.match(await dialog.locator('[role="status"]').innerText(),/Awaiting payment confirmation/);
  assert.deepEqual(await snapshot(page),before);
  assert(await dialog.evaluate(d => {
    const blocks = [d.querySelector("header"),...d.querySelector(".ps-body").children];
    return document.documentElement.scrollWidth <= innerWidth && d.scrollWidth <= d.clientWidth &&
      blocks.every((el,i) => !i || el.getBoundingClientRect().top >= blocks[i-1].getBoundingClientRect().bottom) &&
      [...d.querySelectorAll("button")].every(b => b.offsetHeight >= 44 && b.type==="button") &&
      [...d.querySelectorAll("li,p,dd,dt")].every(el => parseFloat(getComputedStyle(el).fontSize)>=14);
  }));
  if (width===390 && !booking && process.env.PAYSHAP_PREVIEW) await page.pause();
  if (process.env.PAYSHAP_SHOTS && !booking && width!==320) {
    const shot = name => page.screenshot({path:path.join(process.env.PAYSHAP_SHOTS,"PayShap-"+name+".png")});
    await shot(width>500?"desktop":"mobile");
    if(width<500 && await dialog.evaluate(d => d.scrollHeight>d.clientHeight)) {
      await dialog.evaluate(d => d.scrollTop=d.scrollHeight);
      await shot("mobile-instructions");
    }
  }
  await dialog.locator("[data-back]").click();
  assert.equal(await dialog.count(),0);
  assert(await page.locator(button).evaluate(b => b===document.activeElement));
  assert.deepEqual(await snapshot(page),before);
  await page.click(button);
  await dialog.locator("[data-cancel]").click();
  assert.equal(await dialog.count(),0);
  assert.match(await page.locator(".payment-online-notice").innerText(),/cancelled/);
  assert.deepEqual(await snapshot(page),before);
  await page.evaluate(() => {cart.get("one").quantity=3;renderCheckoutSummary()});
  await page.click(button);
  assert.equal(await dialog.locator(".ps-total strong").innerText(),"R374.25");
  await page.keyboard.press("Escape");
  assert.equal(await dialog.count(),0);
  assert(await page.locator("#checkoutForm").isVisible());
  assert.deepEqual(await page.evaluate(()=>[calls,submissions]),[[],[]]);
  for (const method of ["ozow","eft"]) {
    await page.click(".payment-"+method+"-button");
    if (booking) assert.match(await page.locator(".payment-online-notice").innerText(),/not available/);
    else {
      assert.match(await page.locator("#checkoutPaymentDetails").innerText(),method==="ozow"?/SIM-OZOW/:/not activated/);
      await page.click("#checkoutPaymentBack");
    }
  }
  if(!booking) {
    assert.deepEqual(await page.evaluate(()=>calls),["get_storenest_eft_receiving_account"]);
    await page.evaluate(()=>$("checkoutForm").dispatchEvent(new CustomEvent("storenest:paystack-checkout")));
    assert.deepEqual(await page.evaluate(()=>submissions),["Paystack"]);
  }
  await page.check(booking?'[value="pay_at_appointment"]':'[value="pay_on_collection"]');
  assert(await page.locator(".payment-online-section").isHidden());
  if(!booking) assert(await page.locator("#placeOrderButton").isEnabled());
  assert.deepEqual(errors,[]);
  await page.close();
  console.log("PASS",width,booking?"booking":"product");
}
module.exports = {setup,local,snapshot,button};
if (require.main === module) (async()=>{
  const browser = await chromium.launch({headless:!process.env.PAYSHAP_PREVIEW});
  try {
    for(const [width,height] of [[1440,1024],[390,844],[320,700]])
      for(const booking of [false,true]) await check(browser,width,height,booking);
    for(const url of ["https://store.example.invalid"+fixture+"?demo=1","http://127.0.0.1:8400/storefront.html",local]) {
      const {page,errors} = await setup(browser,390,844,url);
      await page.evaluate(remove => {
        localStorage.setItem("payshap","true");
        if(remove) document.querySelector("form#checkoutForm").removeAttribute("data-synthetic-checkout");
      },url===local);
      await page.click(button);
      assert.equal(await page.locator("dialog.sn-payshap").count(),0);
      assert.match(await page.locator(".payment-online-notice").innerText(),/not available/);
      assert.deepEqual(errors,[]);
      await page.close();
    }
    console.log("PASS non-local origin, wrong path and absent fixture marker");
  } finally {await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
