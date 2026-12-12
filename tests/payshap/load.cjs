"use strict";
// Synthetic throughput from signed HTTP submission to committed stub acknowledgement.
// Prepare orders outside the timed interval. No external endpoint or database option.
const assert=require("node:assert/strict"),fs=require("node:fs");
const {randomUUID:uuid}=require("node:crypto");
const {setTimeout:wait}=require("node:timers/promises");
const {handoffFixture}=require("./simulator.cjs");
const {startDetector}=require("../../server/payshap/detector-test.cjs");
const {startHandoff}=require("../../server/payshap/handoff-test.cjs");
const fixtures=require("./fixtures.cjs");
const report=[];
const round=n=>Math.round(n*100)/100;
async function batch(n,fn){
  let next=0;
  await Promise.all(Array.from({length:24},async()=>{while(next<n)await fn(next++)}));
}
async function run(n,db,backend,detector,{deliver},books,consumer){
  const f=await fixtures(db,backend),orders=[],sent=new Map();
  await f.query("insert into public.business_owner_profiles values($1,'Fixture',null)",[f.other]);
  await batch(n,async i=>{
    const input=await f.order({customer:i%2?f.other:f.owner});
    const p=await f.execute(i%2?f.bob:f.alice,"create",input);
    orders[i]={order:input.order,reference:p.reference,tx:uuid()};
  });
  const worker=await startDetector(detector,{enabled:true,workers:24,interval:15});
  const pump=await startHandoff(books,consumer,{enabled:true,interval:30});
  try{
    const start=performance.now();
    await batch(n,async i=>{
      const x=orders[i],stamp=new Date().toISOString();
      sent.set(x.tx,performance.timeOrigin+performance.now());
      const trace=await deliver({schemaVersion:1,environment:"test",provider:"fixture-a",eventId:uuid(),
        transactionId:x.tx,type:"credit",direction:"incoming",status:"confirmed",reference:x.reference,
        amountCents:24950,currency:"ZAR",destinationId:f.dest,destinationVersion:1,occurredAt:stamp,providerAt:stamp});
      assert.equal(trace.at(-1).status,200);
    });
    while(Number((await f.one("select count(*) n from accounting_stub.acknowledgements")).n)<n){
      if(performance.now()-start>180000)throw Error("batch timeout "+n);
      await wait(25);
    }
    const elapsed=performance.now()-start;
    const {rows}=await db.query(`select i.transaction_id,i.order_id,r.reference,
      extract(epoch from pg_xact_commit_timestamp(a.xmin))*1000 as ms
      from accounting_stub.acknowledgements a join accounting_stub.incoming i using(receipt)
      join payshap_test.receipts r on r.id=i.receipt join public.storefront_orders o on o.id=i.order_id
      where i.amount_cents=24950 and o.payment_status='unpaid' and
      (select count(*) from payshap_test.journal j where j.posting=r.id and j.cents=24950)=2`);
    const expected=new Map(orders.map(x=>[x.tx,x]));
    assert.equal(rows.length,n);
    const latency=rows.map(x=>{
      const o=expected.get(x.transaction_id);assert.equal(o.order,x.order_id);assert.equal(o.reference,x.reference);
      return Number(x.ms)-sent.get(x.transaction_id);
    }).sort((a,b)=>a-b);
    for(const table of ["inbox","jobs","decisions","confirmations","receipts"])
      assert.equal(Number((await f.one("select count(*) n from payshap_test."+table)).n),n);
    assert.equal(pump.stats.failures,0);
    const row={payments:n,elapsedMs:round(elapsed),perSecond:round(n*1000/elapsed),
      medianMs:round(latency[Math.ceil(n*.5)-1]),p95Ms:round(latency[Math.ceil(n*.95)-1]),maxMs:round(latency.at(-1))};
    report.push(row);console.log(row);
  }finally{await pump.stop();await worker.stop()}
}
(async()=>{
  for(const n of [64,100,500,1000])await handoffFixture((...args)=>run(n,...args));
  fs.mkdirSync("evidence/step8",{recursive:true});
  fs.writeFileSync("evidence/step8/load.json",JSON.stringify(report,null,2)+"\n");
})().catch(e=>{console.error(e);process.exitCode=1});
