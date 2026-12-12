"use strict";
// Run with NODE_ENV=test node --test tests/payshap/simulator.test.cjs
const assert=require("node:assert/strict");
const test=require("node:test");
const {execFileSync}=require("node:child_process");
const {simulate}=require("./simulator.cjs");

test("unsafe inputs are rejected before a cluster can be initialized",async()=>{
  const original=process.env.PG_BIN;
  process.env.PG_BIN="/no-postgres-in-preflight";
  try {
    for(const option of [{receiverUrl:"https://example.invalid"},{databaseUrl:"postgres://example.invalid"},
        {group:"https://example.invalid"},{key:"external"},{delaySeconds:0},{delaySeconds:86401}])
      await assert.rejects(simulate(option),/Isolated|Invalid scenario/);
    for(const overrides of [{NODE_ENV:"production"},{VERCEL:"1"},{PGHOST:"remote.invalid"},
        {SUPABASE_URL:"https://example.invalid"},{DATABASE_URL:"postgres://example.invalid"},
        {PAYSHAP_PRIVATE_KEY:"external"},{RECEIVER_URL:"http://example.invalid"}]) {
      assert.throws(()=>execFileSync(process.execPath,[require.resolve("./simulator.cjs"),"credits"],{
        env:{...process.env,...overrides},stdio:"pipe"
      }),error=>error.status===1 && error.stderr.toString().includes("Isolated StoreNest test"));
    }
  } finally {
    if(original===undefined) delete process.env.PG_BIN;
    else process.env.PG_BIN=original;
  }
});

test("complete synthetic catalogue and independent rerun",async()=>{
  const report=await simulate();
  assert(report.passed);
  const index=new Map(report.scenarios.map(r=>[r.scenario,r]));
  assert.equal(index.size,report.scenarios.length);
  assert.equal(index.size,130);
  assert.equal(report.totals.events,117);
  assert.equal(report.totals.retries,32);
  for(const cents of [1,1000,10000,24950,100000,1000000]) {
    const row=index.get("checkout-"+cents+"-cents");
    assert.equal(row.expectedCents,String(cents));
    assert.equal(row.delivered[0].amountCents,cents);
    assert.equal(row.delivered[0].reference,row.reference);
    assert.equal(row.before.expected,"pending");
  }
  const duplicate=index.get("concurrent-duplicate");
  assert.equal(duplicate.actual.length,24);
  assert.equal(duplicate.stored,1);
  assert.equal(duplicate.uniqueReceipts,1);
  assert.deepEqual(index.get("lost-ack").actual,["lost",200]);
  assert.deepEqual(index.get("database-recovery").actual,[503,200]);
  assert.equal(index.get("retry-exhaustion").stored,0);
  for(const row of report.scenarios) {
    assert.deepEqual(row.before,row.after);
    assert.deepEqual(row.expected,row.actual);
  }
  const rerun=await simulate({group:"lifecycle",delaySeconds:3600});
  assert(rerun.passed);
  for(const row of rerun.scenarios) {
    const prior=index.get(row.scenario);
    assert.deepEqual(row.actual,prior.actual);
    assert.notEqual(row.order,prior.order);
    assert.notEqual(row.eventIds[0],prior.eventIds[0]);
  }
});
