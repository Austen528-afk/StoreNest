"use strict";
// Run NODE_ENV=test node tests/payshap/matching.cjs. Optional evidence directory
// uses a fixed local path. Never load production URLs, keys or payment data.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const {randomUUID:uuid}=require("node:crypto");
const {setTimeout:wait}=require("node:timers/promises");
const {chromium}=require("playwright");
const {setup,local,snapshot,button}=require("../browser-payshap-checkout.cjs");
const {matchingFixture}=require("./simulator.cjs");
const {startDetector}=require("../../server/payshap/detector-test.cjs");
const fixtures=require("./fixtures.cjs");
const output="evidence/step6";
const results=[],timing=[],examples=[];
const decimal=n=>Math.floor(n/100)+"."+String(n%100).padStart(2,"0");
async function until(fn) {
  for(let i=0;i<400;i++){const result=await fn();if(result)return result;await wait(20)}
  throw Error("Timed out waiting for automatic detection");
}
function record(name,actual,expected) {
  assert.deepEqual(actual,expected,name+" observed "+JSON.stringify(actual));
  results.push({name,actual,expected});
}
async function run(db,backend,detector,provider) {
  const f=await fixtures(db,backend);
  const {one,query,execute,alice,bob,owner,other}=f;
  const {deliver}=provider;
  let worker,version=1;
  async function start(workers=2,interval=15) {
    worker=await startDetector(detector,{enabled:true,workers,interval});
  }
  async function stop() {if(worker) await worker.stop();worker=null}
  async function sale(cents=24950,actor=alice,browser=false) {
    const item=uuid(),customer=actor===alice?owner:other;
    await query("insert into public.business_items(id,business_id,name,price) values($1,$2,'Canvas tote',$3)",
      [item,f.store,decimal(cents)]);
    const input=await f.order({customer,items:[{item_id:item,quantity:1}],subtotal:decimal(cents)});
    const s={item,input,cents,actor,version};
    if (!browser) s.p=await execute(actor,"create",input);
    return s;
  }
  const read=s=>execute(s.actor,"read",{id:s.p.id});
  const cancel=s=>execute(s.actor,"cancel",{id:s.p.id});
  function event(s,patch={}) {
    const at=new Date().toISOString();
    return {schemaVersion:1,environment:"test",provider:"fixture-a",eventId:uuid(),transactionId:uuid(),
      type:"credit",direction:"incoming",status:"confirmed",reference:s.p.reference,
      amountCents:Number(s.p.amountCents),currency:s.p.currency,destinationId:f.dest,
      destinationVersion:s.version,occurredAt:at,providerAt:at,...patch};
  }
  async function send(e,expected=200) {
    const trace=await deliver(e);
    assert.deepEqual(trace.map(x=>x.status),[expected]);
    return trace[0].receipt;
  }
  async function decision(r) {
    return until(()=>one(`select d.reason,d.review,j.retries,j.last_error from payshap_test.decisions d
      join payshap_test.jobs j using(receipt_id) where d.receipt_id=$1`,[r]));
  }
  async function expect(name,r,reason) {
    const result=await decision(r);
    record(name,result.reason,reason);
    return result;
  }
  const claims=async s=>Number((await one("select count(*) from payshap_test.confirmations where order_id=$1",[s.input.order])).count);
  async function ready(s) {
    return (await one("select exists(select from payshap_test.ready_for_accounting() where order_id=$1) as ok",[s.input.order])).ok;
  }
  const latency=r=>one(`select
    extract(epoch from (j.detected_at-pg_xact_commit_timestamp(i.xmin)))*1000 as detection,
    extract(epoch from (pg_xact_commit_timestamp(c.xmin)-j.detected_at))*1000 as matching,
    extract(epoch from pg_xact_commit_timestamp(c.xmin))*1000 as confirmed
    from payshap_test.inbox i join payshap_test.jobs j using(receipt_id)
    join payshap_test.confirmations c using(receipt_id) where i.receipt_id=$1`,[r]);
  try {
    await start();
    const probe=await sale();
    const receipt=await send(event(probe));
    await expect("baseline automatic credit",receipt,"matched");
    record("verified status",(await read(probe)).verification,"verified");
    assert(await ready(probe));
    console.log("PASS verified credit",await latency(receipt));
    fs.mkdirSync(output,{recursive:true});
    const browser=await chromium.launch({headless:true});
    try {
      async function view(cents,mobile,actor) {
        const s=await sale(cents,actor,true);
        const {page,errors}=await setup(browser,mobile?390:1440,mobile?900:1080,local);
        await page.evaluate(price=>{
          const row=cart.get("one");row.quantity=1;row.unitPrice=price;renderCheckoutSummary();
        },decimal(cents));
        let unavailable=false;
        await page.exposeFunction("storeNestTestAttempt",async(action,id)=>{
          if(action==="create") return s.p=await execute(actor,"create",s.input);
          if(unavailable) throw Error("temporary");
          if(!["read","cancel"].includes(action)||id!==s.p.id) throw Error("denied");
          return execute(actor,action,{id});
        });
        const before=await snapshot(page);
        await page.click(button);
        const dialog=page.locator("dialog.sn-payshap");
        const state=async name=>dialog.locator('[data-state="'+name+'"]').waitFor();
        await state("pending");
        assert.equal(await dialog.locator(".ps-total strong").innerText(),"R"+decimal(cents));
        assert((await dialog.locator("dt:has-text('Payment reference') + dd").innerText()).includes(s.p.reference));
        assert.match(await dialog.locator("dt:has-text('Receiving destination') + dd").innerText(),/Cannot receive funds/);
        await page.evaluate(()=>{
          const status=document.querySelector(".ps-status");
          new MutationObserver(()=>{
            if(status.dataset.state==="verified" && !window.verifiedTime)
              window.verifiedTime=performance.timeOrigin+performance.now();
          }).observe(status,{attributes:true,attributeFilter:["data-state"]});
        });
        const shot=async state=>page.screenshot({path:output+"/"+(mobile?"mobile":"desktop")+"-"+state+".png"});
        return {s,page,errors,before,dialog,state,shot,fail:v=>unavailable=v};
      }
      async function complete(v,save=false) {
        const e=event(v.s);
        const startTime=performance.timeOrigin+performance.now();
        const r=await send(e);
        await v.state("verified");
        const shown=await v.page.evaluate(()=>window.verifiedTime);
        const t=await latency(r);
        examples.push({order:v.s.input.order,reference:e.reference,transaction:e.transactionId,
          event:e.eventId,receipt:r,amountCents:e.amountCents});
        timing.push({cents:v.s.cents,detection:Number(t.detection),matching:Number(t.matching),
          checkout:shown-Number(t.confirmed),endToEnd:shown-startTime});
        assert.equal(await claims(v.s),1);
        assert.equal((await read(v.s)).status,"matched");
        assert(await ready(v.s));
        assert(await v.dialog.locator("[data-cancel]").isHidden());
        assert(await v.dialog.evaluate(d=>d.scrollWidth<=d.clientWidth));
        if(save) await v.shot("verified");
        record("browser "+v.s.cents+" cents",(await decision(r)).reason,"matched");
        return e;
      }
      async function close(v){
        await v.dialog.locator("[data-back]").click();
        assert.deepEqual(await snapshot(v.page),v.before);
        assert.deepEqual(v.errors,[]);
        await v.page.close();
      }
      const [a,b]=await Promise.all([view(24950,false,alice),view(24950,true,bob)]);
      assert.notEqual(a.s.p.reference,b.s.p.reference);
      await a.shot("pending");await b.shot("pending");
      for(const action of ["read","cancel"]) await assert.rejects(execute(bob,action,{id:a.s.p.id}),/unavailable/);
      await assert.rejects(execute(alice,"create",b.s.input),/ineligible/);
      await assert.rejects(execute(bob,"matched",{id:b.s.p.id}),/invalid request/);
      await a.page.evaluate(()=>window.dispatchEvent(new CustomEvent("message",{detail:{paid:true}})));
      record("no customer verification",(await read(a.s)).status,"pending");
      const successful=await complete(a,true);
      record("equal amount other customer untouched",await claims(b.s),0);
      await assert.rejects(execute(bob,"read",{id:a.s.p.id}),/unavailable/);
      console.log("Example",a.s.input.order,a.s.p.reference,successful.transactionId);
      await complete(b,true);
      await expect("post-confirmation reversal",await send(event(a.s,{type:"reversal",status:"reversed",
        direction:"outgoing",transactionId:successful.transactionId})),"reversal");
      await a.state("review");
      assert(!(await ready(a.s)));
      await close(a);await close(b);
      for(const cents of [1,1000,10000,100000,1000000]) {
        const v=await view(cents,cents<=10000,alice);
        await complete(v);await close(v);
      }
      const v=await view(24950,true,bob);
      v.fail(true);await v.state("unavailable");v.fail(false);await v.state("pending");
      await expect("browser pending evidence",await send(event(v.s,{status:"pending"})),"pending_verification");
      await v.state("verifying");
      await cancel(v.s);await v.state("cancelled");await close(v);
      console.log("PASS desktop and mobile status polling, independent customers and six prices");
    } finally {await browser.close()}
    async function reject(name,patch,reason,code=200) {
      const s=await sale();
      const e=event(s,typeof patch==="function"?patch(s):patch);
      const r=await send(e,code);
      if(code===200) await expect(name,r,reason);
      else {
        assert.equal((await one("select count(*) from payshap_test.inbox where event_id=$1",[e.eventId])).count,"0");
        record(name+" (HTTP)",code,422);
      }
      assert.equal(await claims(s),0);
    }
    for(const [name,amountCents] of [["under",20000],["over",30000],["cent under",24949],["cent over",24951]])
      await reject(name,{amountCents},amountCents<24950?"underpayment_or_partial":"overpayment");
    await reject("missing reference",{reference:undefined},"missing_reference");
    await reject("unknown reference",{reference:"UNKNOWN"},"unknown_reference");
    await reject("truncated",s=>({reference:s.p.reference.slice(0,-1)}),"unknown_reference");
    await reject("incorrect",s=>({reference:"Z"+s.p.reference.slice(1)}),"unknown_reference");
    await reject("pre-order evidence",{occurredAt:new Date(Date.now()-3000).toISOString()},"invalid_time");
    for(const [name,patch] of Object.entries({currency:{currency:"USD"},destination:{destinationId:uuid()},
      version:{destinationVersion:100},outgoing:{direction:"outgoing"},unsupported:{status:"settled"},
      production:{environment:"production"},lowercase:{reference:"bad"},whitespace:{reference:" ABC"}}))
      await reject(name,patch,null,422);
    const limited=await sale();
    const notice=await deliver(event(limited),{mode:"notice"});
    assert.equal(notice[0].status,200);
    await expect("signed confirmation from notification-only key",notice[0].receipt,"unverified_source");
    assert.equal(await claims(limited),0);
    const partial=await sale();
    for(const amountCents of [10000,14950])
      await expect("partial "+amountCents,await send(event(partial,{amountCents})),"underpayment_or_partial");
    assert.equal(await claims(partial),0);
    const named=await sale(24950,bob);
    await expect("exact valid reference with payer identity unavailable",
      await send(event(partial,{reference:named.p.reference})),"matched");
    assert.equal(await claims(named),1);
    assert.equal(await claims(partial),0);
    await assert.rejects(execute(alice,"read",{id:named.p.id}),/unavailable/);
    const foreign=await sale(1000,bob);
    await expect("other customer's reference wrong amount",await send(event(partial,{reference:foreign.p.reference})),"overpayment");
    assert.equal(await claims(foreign),0);
    const cancelled=await sale();await cancel(cancelled);
    await expect("cancelled",await send(event(cancelled)),"cancelled");
    for(const [name,mutation,reason] of [
      ["version","subtotal=subtotal","stale_order"],["different method","payment_method='card'","other_method"],
      ["order state","status='cancelled'","ineligible_order"],["owner","customer_user_id=null","owner_changed"],
      ["competing payment pending","payment_status='pending'","already_paid_or_ineligible"]]) {
      const s=await sale();
      await query("update public.storefront_orders set "+mutation+" where id=$1",[s.input.order]);
      await expect(name,await send(event(s)),reason);
      assert.equal(await claims(s),0);
    }
    const price=await sale();
    await query("update public.business_items set price=price+1 where id=$1",[price.item]);
    await expect("catalogue change",await send(event(price)),"stale_order");
    const req={type:"request",direction:"outgoing"};
    for(const status of ["created","approved"])
      await reject("request "+status,{...req,status},"request_"+status);
    for(const status of ["pending","notified","failed"])
      await reject(status,{status},status==="failed"?"failed":"pending_verification");
    async function history(name,steps,expected,accepted,held=false) {
      const s=await sale(),transactionId=uuid();
      const base=event(s,{transactionId});
      for(let i=0;i<steps.length;i++) {
        const next={...base,eventId:uuid(),...steps[i]};
        await expect(name+" #"+(i+1),await send(next),expected[i]);
      }
      assert.equal(await claims(s),accepted);
      assert.equal(await ready(s),Boolean(accepted && !held));
      if(held) assert.equal((await read(s)).verification,"review");
    }
    const pend={status:"pending"},fail={status:"failed"};
    const reversal={type:"reversal",direction:"outgoing",status:"reversed"};
    const correction={type:"correction",status:"corrected"};
    await history("pending then confirmed",[pend,{}],["pending_verification","matched"],1);
    await history("pending then failed",[pend,fail],["pending_verification","failed"],0);
    await history("failed then confirmed",[fail,{}],["failed","contradictory_evidence"],0,true);
    await history("confirmed then failed",[{},fail],["matched","contradictory_evidence"],1,true);
    await history("reversal first",[reversal,{}],["reversal","disputed_history"],0,true);
    await history("correction after confirmation",[{},correction],["matched","correction"],1,true);
    const ordered=await sale(),older=event(ordered,{status:"pending"});
    await wait(5);
    await expect("newer confirmation first",await send(event(ordered,{transactionId:older.transactionId})),"matched");
    await expect("older pending after confirmation",await send(older),"superseded");
    assert(await ready(ordered));
    const newer=await sale(),initial=event(newer);
    await expect("original confirmation",await send(initial),"matched");
    await expect("newer pending conflicts",await send(event(newer,{status:"pending",transactionId:initial.transactionId})),"contradictory_evidence");
    assert(!(await ready(newer)));
    await history("duplicate credit status",[{},{}],["matched","duplicate_transaction"],1);
    await history("conflicting amounts",[{}, {amountCents:24951}],["matched","contradictory_evidence"],1,true);
    const repeat=await sale(),first=event(repeat);
    await expect("first genuine credit",await send(first),"matched");
    await expect("second genuine credit",await send(event(repeat)),"additional_credit");
    assert(!(await ready(repeat)));
    assert.equal(await claims(repeat),1);
    const conflict=await sale(),original=event(conflict);
    await expect("before conflict",await send(original),"matched");
    await send({...original,amountCents:1},409);
    record("same-event conflict held",await ready(conflict),false);
    const left=await sale(),right=await sale(24950,bob),shared=uuid();
    await expect("unique transaction owner",await send(event(left,{transactionId:shared})),"matched");
    await expect("transaction reused on second order",await send(event(right,{transactionId:shared})),"contradictory_evidence");
    assert.equal(await claims(right),0);
    assert(!(await ready(left)));
    console.log("PASS negative, cross-owner, duplicate, lifecycle and hold decisions");
    await stop();
    const ambiguous=await sale();
    const both=await Promise.all([send(event(ambiguous)),send(event(ambiguous))]);
    const many=await sale(),wire=event(many);
    const copies=await Promise.all(Array.from({length:24},()=>send(wire)));
    record("24 identical concurrent deliveries",new Set(copies).size,1);
    assert.equal(await claims(many),0);
    await start(24);
    for(const [i,r] of both.entries()) await expect("simultaneous distinct credits "+i,r,"ambiguous_credits");
    assert.equal(await claims(ambiguous),0);
    await expect("worker restart with durable backlog",copies[0],"matched");
    record("24 worker slots one confirmation",await claims(many),1);
    await until(()=>detector.totalCount===24);
    await assert.rejects(query("update public.storefront_orders set payment_method='card' where id=$1",[many.input.order]),/already verified/);
    assert.equal((await cancel(many)).status,"matched");
    await assert.rejects(execute(alice,"create",{...many.input,request:uuid()}),{code:"23505"});
    const burst=await Promise.all(Array.from({length:64},(_,i)=>sale(10000,i%2?alice:bob)));
    const wall=performance.now();
    const ids=await Promise.all(burst.map(s=>send(event(s))));
    await until(async()=>Number((await one("select count(*) from payshap_test.decisions where receipt_id=any($1::uuid[])",[ids])).count)===64);
    const elapsed=performance.now()-wall;
    const concurrent=await Promise.all(ids.map(async (r,i)=>{
      await expect("concurrent order "+(i+1),r,"matched");
      const claim=await one("select order_id from payshap_test.confirmations where receipt_id=$1",[r]);
      assert.equal(claim.order_id,burst[i].input.order);
      const t=await latency(r);
      return {detection:Number(t.detection),matching:Number(t.matching)};
    }));
    record("64 independent orders",new Set(ids).size,64);
    await stop();
    console.log("PASS parallel processing",elapsed);

    // Post-claim fault, inside the same transaction. A sequence survives rollback.
    const transient=await sale(),blocked=await sale(),healthy=await sale();
    await query(`create sequence payshap_test.fault_count;
      create function payshap_test.inject() returns trigger language plpgsql as $$
      begin
        if new.attempt_id='${blocked.p.id}' then raise exception 'fixture permanent'; end if;
        if new.attempt_id='${transient.p.id}' and nextval('payshap_test.fault_count')=1 then
          raise exception 'fixture temporary';
        end if;
        return new;
      end $$;
      create trigger ps_rollback after insert on payshap_test.confirmations
        for each row execute function payshap_test.inject()`);
    const errors=await Promise.all([transient,blocked,healthy].map(s=>send(event(s))));
    await start(2,100);
    await until(async()=>Number((await one("select retries from payshap_test.jobs where receipt_id=$1",[errors[0]]))?.retries)===1);
    await stop();
    record("rolled-back attempt unchanged",(await read(transient)).status,"pending");
    assert.equal(await claims(transient),0);
    await start();
    const resumed=await expect("restart after rollback",errors[0],"matched");
    record("transient retry count",resumed.retries,1);
    const dead=await expect("persistent fault quarantined",errors[1],"processing_failed");
    record("bounded retry count",dead.retries,3);
    await expect("healthy work behind failed event",errors[2],"matched");
    assert.equal(await claims(blocked),0);
    assert.equal((await read(blocked)).verification,"review");
    await query("drop trigger ps_rollback on payshap_test.confirmations;drop function payshap_test.inject();drop sequence payshap_test.fault_count");
    // Hold the order lock until the detector is actually waiting. Neither the
    // worker's receipt selection nor the match outcome is supplied by the test.
    async function race(name,s,compete,reason) {
      const lock=await db.connect();
      let r;
      try {
        await lock.query("begin");
        await lock.query("select id from public.storefront_orders where id=$1 for update",[s.input.order]);
        r=await send(event(s));
        await until(async()=>(await one("select exists(select from pg_stat_activity where application_name='synthetic-detector' and wait_event_type='Lock') as waiting")).waiting);
        await compete(lock);
        await lock.query("commit");
      } finally {await lock.query("rollback");lock.release()}
      await expect(name,r,reason);
      assert.equal(await claims(s),0);
    }
    const cancelledRace=await sale();
    await race("cancel during match",cancelledRace,()=>cancel(cancelledRace),"cancelled");
    const staleRace=await sale();
    await race("order changed during match",staleRace,c=>c.query("update public.storefront_orders set subtotal=100 where id=$1",[staleRace.input.order]),"stale_order");
    const methodRace=await sale();
    await race("competing method during match",methodRace,c=>c.query("update public.storefront_orders set payment_method='card' where id=$1",[methodRace.input.order]),"other_method");
    const destinationRace=await sale();
    await race("revoked before match",destinationRace,()=>f.rotate(++version,1),"wrong_destination");
    const expires=await sale();
    await race("expiry during match",expires,()=>wait(Math.max(0,Date.parse(expires.p.expiresAt)-Date.now()+40)),"expired");
    record("expiry state",(await read(expires)).status,"expired");
    await expect("expired reference",await send(event(expires)),"expired");
    await stop();
    console.log("PASS rollback, recovery and competing decisions");

    await assert.rejects(startDetector(detector));
    await assert.rejects(startDetector(backend,{enabled:true}));
    const oldMode=process.env.NODE_ENV;
    try {
      process.env.NODE_ENV="production";
      await assert.rejects(startDetector(detector,{enabled:true}));
    } finally {process.env.NODE_ENV=oldMode}
    async function roleQuery(role,sql) {
      const c=await db.connect();
      try {
        await c.query("begin;set local role "+role);
        return (await c.query(sql)).rows;
      } finally {await c.query("rollback");c.release()}
    }
    for(const role of ["anon","authenticated","service_role","ps_backend","ps_ingest","ps_detector_fixture","ps_reviewer","ps_handoff"]) {
      const denied=["select * from payshap_test.confirmations","update payshap_test.decisions set review=false",
        "select * from payshap_test.jobs","select * from payshap_test.inbox",
        "update payshap_test.attempts set status='matched'","select payshap_test.evaluate(gen_random_uuid())",
        "update public.storefront_orders set payment_status='paid'","insert into private.publisher_commissions default values",
        "insert into private.platform_fee_obligations default values"];
      if(role!=="ps_detector_fixture") denied.push("select payshap_test.discover()","select payshap_test.process_one()");
      if(role!=="ps_reviewer") denied.push("select * from payshap_test.review_queue()");
      if(role!=="ps_handoff") denied.push("select * from payshap_test.ready_for_accounting()");
      for(const sql of denied) await assert.rejects(roleQuery(role,sql),{code:"42501"});
      record("privilege restrictions "+role,"denied","denied");
    }
    const review=await roleQuery("ps_reviewer","select * from payshap_test.review_queue()");
    assert(review.some(r=>r.reason==="reversal") && review.some(r=>r.reason==="event_conflict"));
    assert.equal((await roleQuery("ps_handoff","select * from payshap_test.ready_for_accounting()")).length,0);
    record("RLS on decision tables",(await one(`select count(*)::int as n from pg_class where
      relnamespace='payshap_test'::regnamespace and relname in ('jobs','decisions','confirmations') and relrowsecurity`)).n,3);
    await assert.rejects(query("delete from payshap_test.confirmations"),/append only/);
    const counts=await one(`select
      (select count(*)::int from payshap_test.inbox) as evidence,
      (select count(*)::int from payshap_test.decisions) as decisions,
      (select count(*)::int from payshap_test.confirmations) as confirmations,
      (select count(*)::int from payshap_test.history where new_status='matched') as transitions,
      (select count(*)::int from public.storefront_orders where payment_status='paid') as paid,
      (select count(*)::int from private.publisher_commissions) as commissions,
      (select count(*)::int from private.platform_fee_obligations) as fees`);
    record("all evidence processed once",counts.decisions,counts.evidence);
    record("one transition per confirmation",counts.transitions,counts.confirmations);
    record("no paid orders or financial postings",counts.paid+counts.fees+counts.commissions,0);
    function stats(samples,fields) {
      return Object.fromEntries(fields.map(field=>{
        const ms=samples.map(t=>t[field]).sort((a,b)=>a-b);
        assert(ms.every(n=>Number.isFinite(n) && n>=0));
        const q=p=>Number(ms[Math.ceil(ms.length*p)-1].toFixed(2));
        return [field,{median:q(0.5),p95:q(0.95),max:q(1)}];
      }));
    }
    const metrics={counts,review:review.length,unit:"milliseconds",browserSamples:timing.length,
      browser:stats(timing,["detection","matching","checkout","endToEnd"]),
      concurrentSamples:concurrent.length,burstElapsed:Number(elapsed.toFixed(2)),
      concurrent:stats(concurrent,["detection","matching"])};
    console.log(JSON.stringify(metrics));
    fs.writeFileSync(output+"/matching-results.json",JSON.stringify({metrics,timing,examples,results},null,2)+"\n");

  } finally {await stop()}
}
matchingFixture(run).then(()=>console.log("PASS",results.length)).catch(e=>{console.error(e);process.exitCode=1});
