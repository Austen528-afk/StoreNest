"use strict";
// Trusted fixture coordinator. Only this harness seeds orders, reads verification
// snapshots and injects faults. The synthetic signer has no table access.
const assert=require("node:assert/strict");
const {randomUUID:uuid}=require("node:crypto");
const {setTimeout:wait}=require("node:timers/promises");
const {setup,button,local}=require("../browser-payshap-checkout.cjs");
const rand=cents=>Math.floor(cents/100)+"."+String(cents%100).padStart(2,"0");

async function checkout(browser,f,input,cents) {
  const {page,errors}=await setup(browser,390,844,local);
  let payment;
  try {
    await page.evaluate(price=>{
      const row=cart.get("one");
      row.quantity=1;
      row.unitPrice=price;
      renderCheckoutSummary();
    },rand(cents));
    await page.exposeFunction("storeNestTestAttempt",async(action,id)=>{
      if(action==="create") return payment=await f.open(input);
      if(action==="read" && id===payment.id) return f.read(payment);
      throw Error("Unsupported checkout action");
    });
    await page.click(button);
    const dialog=page.locator("dialog.sn-payshap");
    await dialog.waitFor();
    assert.equal(await dialog.locator(".ps-total strong").innerText(),"R"+rand(cents));
    assert((await dialog.innerText()).includes(payment.reference));
    await dialog.locator("[data-back]").click();
    assert.deepEqual(errors,[]);
    return payment;
  } finally {await page.close()}
}

async function scenarios(f,provider,report) {
  const {one,query}=f;
  const {deliver}=provider;
  const selected=name=>report.group==="all" || report.group===name;
  const rows=report.scenarios;
  const created=[];
  async function prepare(cents=24950,browser) {
    assert(Number.isSafeInteger(cents) && cents>0);
    const item=uuid();
    await query("insert into public.business_items(id,business_id,name,price) values($1,$2,'Canvas tote',$3)",
      [item,f.store,rand(cents)]);
    const input=await f.order({subtotal:rand(cents),items:[{item_id:item,quantity:1}]});
    const attempt=browser?await checkout(browser,f,input,cents):await f.open(input);
    // The owner-bound read is authoritative for both reference and price.
    const payment=await f.read(attempt);
    assert.equal(payment.status,"pending");
    assert.equal(payment.amountCents,String(cents));
    assert.equal(payment.currency,"ZAR");
    const destination=await one(`select id,version from payshap_test.destinations
      where approved and environment='test' and token='DEMO_LOCAL' and id=$1`,[f.dest]);
    assert(destination);
    const sale={order:input.order,payment,destination};
    created.push(sale);
    return sale;
  }
  async function snapshot(sale) {
    const p=await f.read(sale.payment);
    const o=await one("select status,payment_status from public.storefront_orders where id=$1",[sale.order]);
    return {expected:p.status,order:o.status+"/"+o.payment_status};
  }
  function credit(sale,patch={},age=0) {
    const when=new Date(Date.now()-age*1000).toISOString();
    return {schemaVersion:1,eventId:uuid(),environment:"test",provider:"fixture-a",
      transactionId:uuid(),type:"credit",direction:"incoming",status:"confirmed",
      reference:sale.payment.reference,amountCents:Number(sale.payment.amountCents),
      currency:sale.payment.currency,destinationId:sale.destination.id,
      destinationVersion:sale.destination.version,occurredAt:when,providerAt:when,...patch};
  }
  async function check(name,sale,events,expected,send) {
    const before=await snapshot(sale);
    const results=send?await send():await sequential(events);
    const attempts=results.flat();
    const actual=attempts.map(a=>a.status);
    const accepted=attempts.filter(a=>a.status===200);
    const receipts=[...new Set(accepted.map(a=>a.receipt))];
    const ids=[...new Set(events.map(e=>e.eventId))];
    const records=(await query(`select event_id,receipt_id,received_at,evidence,processing from payshap_test.inbox
      where event_id=any($1::uuid[])`,[ids])).rows;
    const after=await snapshot(sale);
    const row={scenario:name,order:sale.order,transactionIds:[...new Set(events.map(e=>e.transactionId))],
      eventIds:ids,expected,actual,stored:records.length,uniqueReceipts:receipts.length,
      reference:sale.payment.reference,expectedCents:sale.payment.amountCents,
      delivered:events.map(e=>({amountCents:e.amountCents,reference:e.reference??null,
        currency:e.currency,type:e.type,direction:e.direction,status:e.status,occurredAt:e.occurredAt})),
      receipts,before,after,pass:false};
    rows.push(row);
    try {
      assert.deepEqual(actual,expected);
      assert.deepEqual(before,after);
      assert.equal(after.order,"new/unpaid");
      assert.equal(after.expected,name==="after-cancellation"?"cancelled":
        ["after-expiry","revoked-destination","previous-version"].includes(name)?"expired":"pending");
      if(name==="delayed-credit") {
        const signed=await one("select signed_at from payshap_test.deliveries where receipt_id=$1",[receipts[0]]);
        assert(signed.signed_at.getTime()-Date.parse(events[0].occurredAt)>=report.delaySeconds*1000-1000);
      }
      assert.equal(records.length,receipts.length);
      assert.equal(records.length,new Set(events.filter((e,i)=>results[i]?.some(a=>a.status===200))
        .map(e=>e.eventId)).size);
      for(const record of records) {
        const original=events.find(e=>e.eventId===record.event_id);
        assert.equal(record.evidence.toString(),JSON.stringify(original));
        assert.equal(record.processing,"received");
        assert(receipts.includes(record.receipt_id));
        for(const result of accepted.filter(a=>a.receipt===record.receipt_id))
          assert.equal(Date.parse(result.receivedAt),record.received_at.getTime());
      }
      row.pass=true;
    } catch(error) {row.failure=error.code||"assertion"}
    return row;
  }
  async function sequential(events) {
    const results=[];
    for(const e of events) results.push(await deliver(e));
    return results;
  }
  const single=(name,sale,patch={},status=200,age=0)=>
    check(name,sale,[credit(sale,patch,age)],[status]);
  const flow=async(name,sale,changes,reverse=false)=>{
    const transactionId=uuid();
    const events=changes.map((patch,i)=>credit(sale,{transactionId,...patch},changes.length-i));
    if(reverse) events.reverse();
    return check(name,sale,events,events.map(()=>200));
  };

  // Exercise late arrivals before creating long-lived pending attempts. The
  // fixture rotates only when no active payment would be invalidated.
  if(selected("lifecycle") || selected("mismatch")) {
    await f.rotate(2,1);
    const late=await prepare();
    await wait(Math.max(0,Date.parse(late.payment.expiresAt)-Date.now()+30));
    assert.equal((await f.read(late.payment)).status,"expired");
    await single("after-expiry",late);
    await f.rotate(3);
    if(selected("mismatch")) {
      await single("revoked-destination",late,{},422);
      await single("previous-version",late,{destinationVersion:1},422);
    }
  }
  if(selected("credits")) {
    const browser=await require("playwright").chromium.launch({headless:true});
    try {
      for(const cents of [1,1000,10000,24950,100000,1000000]) {
        const sale=await prepare(cents,browser);
        await single("checkout-"+cents+"-cents",sale);
      }
    } finally {await browser.close()}
  }
  if(selected("lifecycle")) {
    const sale=await prepare();
    await single("delayed-credit",sale,{},200,report.delaySeconds);
    await single("pending",sale,{status:"pending"});
    await single("failure",sale,{status:"failed"});
    await flow("pending-confirmed",sale,[{status:"pending"},{}]);
    await flow("pending-failed",sale,[{status:"pending"},{status:"failed"}]);
    const request={type:"request",direction:"outgoing",status:"created"};
    await single("request-created",sale,request);
    await flow("request-approved-only",sale,[request,{...request,status:"approved"}]);
    await flow("reversal",sale,[{},{type:"reversal",direction:"outgoing",status:"reversed"}]);
    await flow("correction",sale,[{},{type:"correction",status:"corrected",amountCents:24951}]);
    await flow("out-of-order",sale,[{status:"pending"},{}],true);
    const cancelled=await prepare();
    assert.equal((await f.cancel(cancelled.payment)).status,"cancelled");
    await single("after-cancellation",cancelled);
  }
  if(selected("mismatch")) {
    const sale=await prepare(),other=await prepare(1000);
    const ref=sale.payment.reference;
    for(const [name,amountCents] of [["under",20000],["over",30000],["cent-under",24949],["cent-over",24951]])
      await single(name,sale,{amountCents});
    await check("partial-credits",sale,[credit(sale,{amountCents:10000}),credit(sale,{amountCents:14950})],[200,200]);
    await check("same-amount-credits",sale,[credit(sale),credit(sale)],[200,200]);
    for(const [name,reference] of [["missing",undefined],["unknown","UNKNOWN123"],["incorrect","Z"+ref.slice(1)],
      ["other-order",other.payment.reference],["truncated",ref.slice(0,-1)]])
      await single("reference-"+name,sale,{reference});
    // A hex reference can contain digits only. Select one with letters for this mutation.
    let letters=sale;
    for(let i=0;i<8 && !/[A-F]/.test(letters.payment.reference);i++) letters=await prepare();
    assert.match(letters.payment.reference,/[A-F]/);
    await single("reference-lowercase",letters,{reference:letters.payment.reference.toLowerCase()},422);
    await single("reference-whitespace",sale,{reference:ref+" "},422);
    await single("unknown-destination",sale,{destinationId:uuid()},422);
    await single("currency",sale,{currency:"USD"},422);
    await single("direction",sale,{direction:"outgoing"},422);
    await single("production-event",sale,{environment:"production"},422);
    for(const mode of ["invalid","outside"]) {
      const e=credit(sale);
      await check(mode==="invalid"?"bad-signature":"cross-environment-key",sale,[e],[401],
        async()=>[await deliver(e,{mode})]);
    }
  }
  if(selected("recovery")) {
    const sale=await prepare();
    const repeat=async(name,n,parallel=false)=>{
      const e=credit(sale),events=Array(n).fill(e);
      return check(name,sale,events,Array(n).fill(200),
        parallel?()=>Promise.all(events.map(event=>deliver(event))):undefined);
    };
    await repeat("duplicate",2);
    await repeat("repeated",5);
    await repeat("concurrent-duplicate",24,true);
    const replay=credit(sale),nonce=uuid();
    await check("nonce-replay",sale,[replay,replay],[200,409],
      async()=>[await deliver(replay,{nonce}),await deliver(replay,{nonce})]);
    const conflict=credit(sale);
    await check("event-conflict",sale,[conflict,{...conflict,amountCents:100}],[200,409]);
    await flow("same-transaction-different-amounts",sale,[{},{amountCents:25000}]);
    const txn=uuid();
    const first=credit(sale,{transactionId:txn,status:"pending"},5);
    const second=credit(sale,{transactionId:txn});
    await check("out-of-order-duplicates",sale,[second,first,second,first],[200,200,200,200]);
    const lost=credit(sale);
    await check("lost-ack",sale,[lost],["lost",200],async()=>[await deliver(lost,{mode:"lost"})]);
    const offline=credit(sale);
    await check("offline-recovery",sale,[offline],["offline",200],
      async()=>[await provider.unavailable(offline,false)]);
    const failed=credit(sale);
    await check("retry-exhaustion",sale,[failed],["offline","offline","offline","exhausted"],
      async()=>[await provider.unavailable(failed,true)]);
    const restart=credit(sale);
    await check("restart-retry",sale,[restart,restart],[200,200],async()=>{
      const prior=await deliver(restart);
      await provider.restart();
      return [prior,await deliver(restart)];
    });
    const fault=credit(sale);
    await check("database-recovery",sale,[fault],[503,200],async()=>{
      await query(`create function payshap_test.fail_delivery() returns trigger language plpgsql as $$
        begin raise exception 'fixture failure'; end $$;
        create trigger ps_fixture_failure after insert on payshap_test.deliveries
        for each row execute function payshap_test.fail_delivery()`);
      const restore=()=>query("drop trigger if exists ps_fixture_failure on payshap_test.deliveries");
      try {
        return [await deliver(fault,{recover:async()=>{
          assert.equal((await one("select count(*) from payshap_test.inbox where event_id=$1",[fault.eventId])).count,"0");
          await restore();
        }})];
      } finally {
        await restore();
        await query("drop function payshap_test.fail_delivery()");
      }
    });
    const independent=await Promise.all(Array.from({length:64},()=>prepare(10000)));
    const batch=await Promise.all(independent.map((order,i)=>single("parallel-"+(i+1),order)));
    for(const key of ["order","eventIds","transactionIds","receipts"])
      assert.equal(new Set(batch.flatMap(r=>r[key])).size,64);
    const mixed=[{},{status:"pending"},{status:"failed"},{currency:"USD"},{amountCents:0}];
    await Promise.all(mixed.map((patch,i)=>single("mixed-"+(i+1),sale,patch,i<3?200:422)));
  }
  const totals=await one(`select
    (select count(*) from payshap_test.inbox)::int as events,
    (select count(*) from payshap_test.deliveries where outcome='accepted')::int as originals,
    (select count(*) from payshap_test.deliveries where outcome='retry')::int as retries,
    (select count(*) from public.storefront_orders where payment_status<>'unpaid')::int as changed,
    (select count(*) from payshap_test.attempts where status not in ('pending','expired','cancelled'))::int as unexpected,
    (select count(*) from private.platform_fee_obligations)::int as fees,
    (select count(*) from private.publisher_commissions)::int as commissions`);
  assert.equal(totals.changed+totals.unexpected+totals.fees+totals.commissions,0);
  assert.equal(totals.events,totals.originals);
  // In this catalogue no event or transaction identity crosses scenario boundaries.
  for(const field of ["transactionIds","eventIds","receipts"]) {
    const ids=rows.flatMap(row=>row[field]);
    assert.equal(ids.length,new Set(ids).size);
  }
  const success=rows.filter(r=>r.scenario.startsWith("checkout-"));
  if(selected("credits")) {
    assert.equal(new Set(success.map(r=>r.order)).size,6);
    assert(success.every(r=>r.uniqueReceipts===1 && r.stored===1));
  }
  assert.equal(totals.events,new Set(rows.flatMap(r=>r.receipts)).size);
  assert.equal(new Set(created.map(s=>s.payment.reference)).size,created.length);
  report.totals={...totals,orders:created.length};
  rows.sort((a,b)=>a.scenario.localeCompare(b.scenario,"en",{numeric:true}));
}
module.exports={scenarios};
