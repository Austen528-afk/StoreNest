"use strict";
const assert=require("node:assert/strict");
const {randomUUID:uuid}=require("node:crypto");
const {setTimeout:wait}=require("node:timers/promises");
const fs=require("node:fs");
const {handoffFixture}=require("./simulator.cjs");
const fixtures=require("./fixtures.cjs");
const {startDetector}=require("../../server/payshap/detector-test.cjs");
const {startHandoff}=require("../../server/payshap/handoff-test.cjs");
const checks=[];
function check(name,v){assert.ok(v,name);checks.push(name)}
async function until(fn){
  for(let i=0;i<500;i++){const v=await fn();if(v)return v;await wait(20)}
  throw Error("timeout "+fn);
}
async function test(db,backend,detector,{deliver},books,consumer){
  const f=await fixtures(db,backend);
  const {query,one,alice,bob,execute}=f;
  await query("insert into public.business_owner_profiles values($1,'Synthetic owner',null)",[f.other]);
  const worker=await startDetector(detector,{enabled:true,interval:10,workers:4});
  const parallel=(n,fn)=>Promise.all(Array.from({length:n},(_,i)=>fn(i)));
  let pump;
  const start=async()=>{pump=await startHandoff(books,consumer,{enabled:true,interval:15})};
  const stop=async()=>{if(pump){await pump.stop();pump=null}};
  const call=async(pool,sql,key)=>(await pool.query(sql,[key])).rows[0].id;
  const post=k=>call(books,"select payshap_test.book($1) id",k);
  const dispatch=k=>call(books,"select payshap_test.dispatch($1) id",k);
  const accept=k=>call(consumer,"select accounting_stub.accept($1) id",k);
  const state=s=>one(`select o.payment_status,a.status,c.id as confirmation,r.id as receipt,
    i.receipt as delivered,i.amount_cents,i.method,i.business_id,i.transaction_id,
    ack.acknowledgement,ack.outcome,ack.accepted_at>=i.submitted_at and i.submitted_at>=r.posted_at
    and r.posted_at>=c.verified_at as ordered from public.storefront_orders o
    join payshap_test.attempts a on a.order_id=o.id
    left join payshap_test.confirmations c on c.attempt_id=a.id
    left join payshap_test.receipts r on r.confirmation=c.id
    left join accounting_stub.incoming i on i.receipt=r.id
    left join accounting_stub.acknowledgements ack on ack.receipt=i.receipt where o.id=$1`,[s.order]);
  async function sale(user=alice){
    const input=await f.order({customer:user===alice?f.owner:f.other});
    const p=await execute(user,"create",input);
    const now=new Date().toISOString();
    return {order:input.order,p,event:{schemaVersion:1,environment:"test",provider:"fixture-a",
      eventId:uuid(),transactionId:uuid(),type:"credit",direction:"incoming",status:"confirmed",
      reference:p.reference,amountCents:24950,currency:"ZAR",destinationId:f.dest,destinationVersion:1,
      occurredAt:now,providerAt:now}};
  }
  async function send(s,patch={},expected=200,options={}){
    const [r]=await deliver({...s.event,...patch},options);
    assert.equal(r.status,expected);
    if(expected===200)return (await until(()=>one("select reason from payshap_test.decisions where receipt_id=$1",[r.receipt]))).reason;
  }
  const reverse=s=>send(s,{eventId:uuid(),type:"reversal",direction:"outgoing",status:"reversed"});
  const verified=async()=>{
    const s=await sale();assert.equal(await send(s),"matched");return s;
  };
  const completed=s=>until(async()=>{const a=await state(s);return a.acknowledgement && a});
  const denied=async(name,fn)=>{await assert.rejects(fn,{code:"42501"});check(name,true)};
  try{
    await assert.rejects(startHandoff(books,consumer),/Isolated/);
    await assert.rejects(startHandoff(consumer,books,{enabled:true}),/Unexpected/);
    check("Explicit opt-in and separate roles required",true);
    check("Arbitrary IDs fail closed",!await dispatch(uuid()) && !await accept(uuid()));
    await start();
    const [s,other]=await Promise.all([sale(),sale(bob)]);
    check("Independent equal orders have distinct references",s.p.reference!==other.p.reference);
    check("Authenticated matched credit",await send(s)==="matched");
    const done=await completed(s);
    check("Automatic exact order, amount, business, transaction and method",done.method==="payshap" &&
      done.business_id===f.store && done.transaction_id===s.event.transactionId && done.amount_cents==="24950" &&
      done.receipt===done.delivered && !(await state(other)).confirmation);
    check("Verified then booked then delivered then acknowledged in suspense",done.ordered &&
      done.outcome==="received_in_suspense" && done.payment_status==="unpaid" && done.status==="matched");
    check("Customer still sees verified",(await execute(alice,"read",{id:s.p.id})).verification==="verified");
    await assert.rejects(execute(bob,"read",{id:s.p.id}));
    await parallel(24,()=>send(s));
    check("Duplicate financial transaction rejected",await send(s,{eventId:uuid()})==="duplicate_transaction");
    check("Duplicate deliveries preserve acknowledgement",(await state(s)).acknowledgement===done.acknowledgement);
    const rejected=[other];
    for(const [name,patch,status,options] of [
      ["unverified issuer",{},200,{mode:"notice"}],["pending",{status:"pending"}],
      ["failed",{status:"failed"}],["amount",{amountCents:24949}],["unknown",{reference:"UNKNOWN"}],
      ["request",{type:"request",direction:"outgoing",status:"approved"}],
      ["wrong destination",{destinationId:uuid()},422],["production",{environment:"production"},422]]){
      const x=await sale();rejected.push(x);
      check(name+" never matches",await send(x,patch,status,options)!=="matched");
    }
    const mark=pump.stats.passes;
    await until(()=>pump.stats.passes>=mark+2);
    for(const x of rejected)assert.equal((await state(x)).receipt,null);
    check("No rejected or unpaid customer input dispatched",pump.stats.failures===0);
    await stop();
    const v=await verified(),initial=await state(v);
    check("Verification alone cannot acknowledge",!initial.receipt && !initial.acknowledgement && initial.confirmation);
    const k=await post(initial.confirmation);
    check("No acknowledgement before delivery",k && !await accept(k));
    const deliveries=await parallel(24,()=>dispatch(k));
    check("24 competing dispatches share one receipt",deliveries.every(id=>id===k));
    check("Delivery alone cannot acknowledge",!(await state(v)).acknowledgement);
    const replies=await parallel(24,()=>accept(k));
    check("24 concurrent consumers share one acknowledgement",replies[0] && new Set(replies).size===1);
    check("Lost reply after commit replays original acknowledgement",await accept(k)===replies[0]);
    await denied("Producer cannot acknowledge",()=>books.query("select accounting_stub.accept($1)",[k]));
    await denied("Consumer cannot dispatch",()=>consumer.query("select payshap_test.dispatch($1)",[k]));
    await denied("Consumer cannot edit inbox",()=>consumer.query("delete from accounting_stub.incoming"));
    await denied("Consumer cannot mark orders paid",()=>consumer.query("update public.storefront_orders set payment_status='paid'"));
    for(const role of ["anon","authenticated","ps_backend","service_role","ps_detector"]){
      const client=await db.connect();
      try{
        await client.query("set role "+role);
        await denied(role+" cannot read acknowledgements",()=>client.query("select * from accounting_stub.acknowledgements"));
        await denied(role+" cannot dispatch",()=>client.query("select payshap_test.dispatch($1)",[k]));
        await denied(role+" cannot acknowledge",()=>client.query("select accounting_stub.accept($1)",[k]));
      }finally{client.release(true)}
    }
    for(const table of ["incoming","acknowledgements"]){
      await assert.rejects(query("delete from accounting_stub."+table));
      check(table+" immutable with RLS",(await one("select relrowsecurity from pg_class where oid=$1::regclass",["accounting_stub."+table])).relrowsecurity);
    }
    const blocked=await verified(),b=await post((await state(blocked)).confirmation);
    await reverse(blocked);check("Reversal before dispatch",!await dispatch(b));
    const late=await verified(),l=await post((await state(late)).confirmation);
    await dispatch(l);await reverse(late);
    check("Reversal blocks in-flight acknowledgement",!await accept(l));
    check("Reversed delivery excluded from retry scan",(await consumer.query("select * from accounting_stub.pending()")).rowCount===0);
    check("Reversed receipt excluded from dispatch scan",(await books.query("select * from payshap_test.awaiting_dispatch()")).rowCount===0);
    await reverse(v);
    check("Post-ack reversal holds original without overwrite",!await accept(k) &&
      (await state(v)).acknowledgement===replies[0] && !!await one("select from payshap_test.receipt_review() where posting=$1 and reason='reversal'",[k]));
    for(const table of ["incoming","acknowledgements"]){
      const x=await verified();
      await query(`create function accounting_stub.fail() returns trigger language plpgsql as $$
        begin raise exception 'failure at commit'; end $$;
        create constraint trigger fault after insert on accounting_stub.${table} deferrable initially deferred
        for each row execute function accounting_stub.fail()`);
      await start();await until(()=>pump.stats.failures>0);await stop();
      const a=await state(x);
      check(table+" deferred commit failure rolls back only failed stage",a.receipt && !a.acknowledgement &&
        Boolean(a.delivered)===(table==="acknowledgements"));
      await query(`drop trigger fault on accounting_stub.${table};drop function accounting_stub.fail()`);
      await start();const recovered=await completed(x);await stop();
      check(table+" restart resumes original receipt",recovered.receipt===a.receipt && recovered.ordered);
    }
    await start();
    const burst=await parallel(64,async i=>{const x=await sale(i%2?alice:bob);assert.equal(await send(x),"matched");return x});
    await until(async()=>Number((await one("select count(*) n from accounting_stub.acknowledgements")).n)>=68);
    const states=await Promise.all(burst.map(state));
    check("64 simultaneous independent credits",states.every(a=>a.ordered && a.acknowledgement) &&
      new Set(states.map(a=>a.acknowledgement)).size===64 && !pump.stats.failures);
    await stop();
    const totals=await one(`select (select count(*)::int from payshap_test.confirmations) verified,
      (select count(*)::int from payshap_test.receipts) booked,
      (select count(*)::int from accounting_stub.incoming) delivered,
      (select count(*)::int from accounting_stub.acknowledgements) acknowledged,
      (select count(*)::int from public.storefront_orders where payment_status='paid') paid,
      (select count(*)::int from private.platform_fee_obligations) fees,
      (select count(*)::int from private.publisher_commissions) commissions,
      sum(cents) filter(where side='debit')::int debits,sum(cents) filter(where side='credit')::int credits
      from payshap_test.journal`);
    assert.deepEqual(totals,{verified:70,booked:70,delivered:69,acknowledged:68,paid:0,fees:0,commissions:0,debits:1746500,credits:1746500});
    check("Exact reconciliation including pre-dispatch and pre-ack reversal holds",true);
    const report={database:(await one("show server_version")).server_version,environment:"test",unit:"ZAR cents",
      outcome:"Synthetic receipt acknowledgement only. One reversal before dispatch, one before acceptance and one after acceptance. No final paid transition.",totals,checks};
    fs.mkdirSync("evidence/step7",{recursive:true});
    fs.writeFileSync("evidence/step7/handoff.json",JSON.stringify(report,null,2)+"\n");
    console.log("PASS",checks.length,totals);
  }finally{await stop();await worker.stop()}
}
handoffFixture(test).catch(e=>{console.error(e);process.exitCode=1});
