"use strict";
const assert = require("node:assert/strict");
const {createHmac} = require("node:crypto");
const {readFile} = require("node:fs/promises");
const {join} = require("node:path");
const {chromium} = require("playwright");
const {markup, handlers, selector} = require("../eft-checkout-browser-fixture.cjs");

const kota = "aaaaaaaa-0000-4000-8000-000000000001";
const drinks = "bbbbbbbb-0000-4000-8000-000000000002";

function customerToken(sub) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = encode({alg:"HS256", typ:"JWT"}) + "." +
    encode({role:"authenticated", sub, exp:Math.floor(Date.now()/1000)+120});
  return claims + "." + createHmac("sha256",process.env.PGRST_JWT_SECRET).update(claims).digest("base64url");
}

async function checkout(browser, customer, stores) {
  const page = await browser.newPage();
  try {
    // Supply a local session and basket. The visible form, handlers, database RPC and pricing are real.
    await page.route("https://checkout.test/", route => route.fulfill({contentType:"text/html", body:markup +
      '<div id="checkoutSuccessView"></div><div id="cartTitle"></div><div id="cartReviewView"></div>'}));
    await page.goto("https://checkout.test/");
    await page.exposeFunction("checkoutRpc", async (name, args) => {
      assert.equal(name,"open_expected_eft_checkout");
      const response = await fetch("http://127.0.0.1:54331/rpc/open_expected_eft_checkout", {
        method:"POST", headers:{"content-type":"application/json", authorization:"Bearer "+customerToken(customer)},
        body:JSON.stringify(args)
      });
      assert.equal(response.status,200,await response.clone().text());
      return {data:await response.json()};
    });
    await page.addScriptTag({content:selector});
    await page.evaluate(({customer,stores}) => {
      window.$ = id => document.getElementById(id);
      window.money = amount => "R"+amount.toFixed(2);
      const user = {id:customer,phone:"0000000000"};
      window.checkoutVerifiedUser = user;
      window.checkoutVerifiedProfile = {profile_name:"Test Customer"};
      window.StoreNestCustomerAuth = {getProfile:async () => window.checkoutVerifiedProfile};
      window.storefrontClient = {auth:{getUser:async () => ({data:{user}})}, rpc:window.checkoutRpc};
      window.activePublicBusiness = {id:stores[0]};
      window.globalCheckoutRows = stores.map(id => ({businessId:id,itemId:id,quantity:1,cartKey:id}));
      $("checkoutForm").hidden = false;
      $("checkoutContactFields").hidden = false;
    },{customer,stores});
    await page.addScriptTag({content:handlers});
    await page.locator('[value="online"]').check();
    await page.locator(".payment-eft-button").click();
    const reference = await page.getByText(/^SN[A-F0-9]{14}$/).innerText({timeout:6000});
    await page.getByText("TEST ONLY",{exact:true}).waitFor();
    const cents = stores.length === 1 ? 3500 : 5000;
    assert.equal(await page.locator("#checkoutPaymentTotal").innerText(),"R"+(cents/100).toFixed(2));
    return {customer, stores, reference, cents};
  } finally { await page.close(); }
}

module.exports = async function run({dir, cli, sql, snapshot, timingFile, restart}) {
  const customers = Array.from({length:12}, (_,i) => "00000000-0000-4000-8000-"+String(101+i).padStart(12,"0"));
  sql("insert into auth.users(id) values "+customers.map(id => "('"+id+"')").join(","));
  sql("insert into public.customer_profiles(user_id,profile_name,place) select id,'Test Customer','Test Place' "+
    "from auth.users where not exists (select from public.customer_profiles where user_id=auth.users.id)");
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
  const receipts = [];
  try {
    for (let i=0; i<customers.length; i+=2) {
      receipts.push(...await Promise.all([checkout(browser,customers[i],[kota]), checkout(browser,customers[i+1],[kota,drinks])]));
    }
  } finally { await browser.close(); }
  assert.equal(new Set(receipts.map(r=>r.reference)).size,customers.length);
  const before = snapshot();
  async function prepare(receipt, scenario, label) {
    const path = join(dir,label);
    await cli("prepare",path,scenario,receipt.reference,String(receipt.cents));
    return path;
  }
  const plans = await Promise.all(receipts.map((r,i)=>prepare(r,"correct","checkout-"+i)));
  await Promise.all(plans.map(async path => assert.match(await cli("send",path),/HTTP 201/)));
  const references = receipts.map(r=>"'"+r.reference+"'").join(",");
  const records = () => JSON.parse(sql(`select jsonb_agg(to_jsonb(x) order by reference) from (
    select p.reference,p.customer_id,p.status,p.amount_cents,e.authenticated_body,e.signature_hex,
      m.matching_outcome,m.order_ids,d.detection_state,c.event_id as claim,
      (select jsonb_agg(jsonb_build_array(o.id,o.business_id,o.customer_user_id,o.subtotal,o.status,o.payment_status) order by o.id)
       from storenest_private.eft_payment_orders l join public.storefront_orders o on o.id=l.order_id where l.payment_id=p.id) as orders
    from storenest_private.expected_eft_payments p
    join storenest_private.development_eft_matching_history m on m.candidate_payment_id=p.id
    join storenest_private.development_eft_events e using(provider,event_id)
    join storenest_private.development_eft_detections d using(provider,event_id)
    join storenest_private.eft_dev_payment_claims c on (c.provider,c.event_id,c.payment_id)=(e.provider,e.event_id,p.id)
    where p.reference in (${references})) x`));
  const rows = records();
  assert.equal(rows.length,receipts.length);
  for (const r of receipts) {
    const row = rows.find(x=>x.reference===r.reference);
    assert.equal(row.customer_id,r.customer);
    assert.equal(row.status,"pending");
    assert.equal(row.amount_cents,r.cents);
    const event = JSON.parse(row.authenticated_body);
    assert.equal(event.reference,r.reference);
    assert.equal(event.event_id,row.claim);
    assert.equal(row.matching_outcome,"matched");
    assert.equal(row.detection_state,"detected");
    assert.deepEqual(row.order_ids.sort(),row.orders.map(o=>o[0]).sort());
    assert.deepEqual(row.orders.map(o=>o[1]).sort(),[...r.stores].sort());
    for (const [,store,owner,subtotal,status,payment] of row.orders) {
      assert.deepEqual([owner,subtotal,status,payment],[r.customer,store===kota?35:15,"awaiting_payment","pending"]);
    }
  }
  const timings = new Map((await readFile(timingFile,"utf8")).trim().split("\n").map(line=>JSON.parse(line)).map(
    ([signature,arrival,finish])=>[signature,finish-arrival]));
  const durations = rows.map(r=>timings.get(r.signature_hex)).sort((a,b)=>a-b);
  assert.ok(durations.every(ms=>ms>=0 && ms<2000));
  await restart();
  await Promise.all(plans.map(async path => assert.match(await cli("send",path),/HTTP 200/)));
  assert.deepEqual(records(),rows);
  for (const [scenario,expected] of [["wrong-reference","unmatched_reference"],["wrong-amount","amount_mismatch"],
    ["pending","not_settled"],["invalid-signature",null]]) {
    const path = await prepare(receipts[0],scenario,"negative-"+scenario);
    const delivery = await cli("send",path);
    const {run} = JSON.parse(await readFile(path,"utf8"));
    const result = sql("select matching_outcome from storenest_private.development_eft_matching_history "+
      "where provider='sim-test' and transaction_id='"+run+"-t1'");
    assert.equal(result,expected || "");
    assert.match(delivery,expected ? /HTTP 201/ : /HTTP 401/);
  }
  assert.equal(snapshot(),before);
  const n=durations.length;
  console.log("PASS 16 synthetic credits: 12 matched, 4 expected non-matches/rejections, 0 unexpected failures; 12 restart replays. "+
    "HTTP arrival through committed match response (ms): "+JSON.stringify({min:durations[0],median:(durations[n/2-1]+durations[n/2])/2,
      p95:durations[Math.ceil(.95*n)-1],max:durations[n-1]}));
};
