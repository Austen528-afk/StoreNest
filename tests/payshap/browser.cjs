"use strict";
const assert=require("node:assert/strict");
const {chromium}=require("playwright");
const {randomUUID:uuid}=require("node:crypto");
const {setup,local,snapshot,button}=require("../browser-payshap-checkout.cjs");
const fixtures=require("./fixtures.cjs");
require("./cluster.cjs")(async (db,backend)=>{
  const {order,execute,alice,read,one,rotate}=await fixtures(db,backend);
  const browser=await chromium.launch({headless:!process.env.PAYSHAP_PREVIEW});
  try {
    for(const [width,height] of [[1440,1024],[390,844],[320,700]]) {
      const {page,errors}=await setup(browser,width,height,local);
      const input=await order();
      let last;
      // Bind a single synthetic session and order on the Node side. No browser
      // parameter selects an owner, database, amount, destination or TTL.
      await page.exposeFunction("storeNestTestAttempt",async (action,id)=>{
        if(action==="create") {
          if(last && (await read(last)).status!=="pending") input.request=uuid();
          last=await execute(alice,action,input);
          return last;
        }
        return execute(alice,action,{id});
      });
      const before=await snapshot(page);
      const dialog=page.locator("dialog.sn-payshap");
      const show=async()=>{
        await page.click(button);
        await dialog.waitFor({state:"visible"});
        return {...last};
      };
      const exit=async control=>{
        await dialog.locator(control).click();
        await dialog.waitFor({state:"detached"});
      };
      const p=await show();
      assert.equal(await dialog.locator(".ps-total strong").innerText(),"R249.50");
      assert.equal(await dialog.locator("time").getAttribute("datetime"),p.expiresAt);
      assert.match(await dialog.innerText(),new RegExp("DO NOT PAY · "+p.reference));
      assert.match(await dialog.locator('[role=status]').innerText(),/Awaiting/);
      assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth && document.documentElement.scrollWidth<=innerWidth));
      if(process.env.PAYSHAP_PREVIEW && width===390) await page.pause();
      await exit("[data-back]");
      assert.deepEqual(await snapshot(page),before);
      assert.deepEqual(await read(p),p);
      assert.deepEqual(await show(),p);
      await exit("[data-cancel]");
      assert.equal((await read(p)).status,"cancelled");
      assert.deepEqual(await snapshot(page),before);
      // Neither displayed total is authoritative.
      await page.evaluate(()=>{for(const id of ["checkoutTotal","checkoutSubmitTotal"]) document.getElementById(id).textContent="R0.01"});
      const next=await show();
      assert.notEqual(next.reference,p.reference);
      assert.equal(await dialog.locator(".ps-total strong").innerText(),"R249.50");
      await exit("[data-back]");
      await page.evaluate(()=>renderCheckoutSummary());
      for(const method of ["eft","ozow"]) {
        const current=await show();
        await exit("[data-back]");
        await page.click(".payment-"+method+"-button");
        await page.waitForSelector("#checkoutPaymentBack");
        assert.equal((await read(current)).status,"cancelled");
        await page.click("#checkoutPaymentBack");
      }
      const offline=await show();
      await exit("[data-back]");
      await page.click('[value="pay_on_collection"]');
      await page.waitForSelector(".payment-online-section",{state:"hidden"});
      assert.equal((await read(offline)).status,"cancelled");
      assert.equal((await one("select payment_status from public.storefront_orders where id=$1",[input.order])).payment_status,"unpaid");
      if(width===320) {
        await rotate(2,1);
        await page.check('[value="online"]');
        const expiring=await show();
        await dialog.getByText(/Test payment expired/).waitFor();
        assert.equal((await read(expiring)).status,"expired");
        await exit("[data-back]");
      }
      assert.deepEqual(errors,[]);
      await page.close();
      console.log("PASS database-backed checkout",width);
    }
  } finally { await browser.close(); }
}).catch(e=>{console.error(e);process.exitCode=1});
