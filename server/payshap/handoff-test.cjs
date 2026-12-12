"use strict";
const {setTimeout:wait}=require("node:timers/promises");
const book=require("./accounting-test.cjs");

// Three independently committed operations. Each pass resumes from durable keys.
async function startHandoff(ledger,consumer,{enabled=false,interval=50}={}){
  if(enabled!==true || process.env.NODE_ENV!=="test" || process.env.VERCEL ||
    !Number.isInteger(interval) || interval<10 || interval>5000) throw Error("Isolated handoff required");
  for(const [pool,user] of [[ledger,"ps_books_fixture"],[consumer,"sn_consumer_fixture"]]){
    if(pool.options.host!=="127.0.0.1" || pool.options.user!==user ||
       pool.options.database!=="payshap_synthetic")throw Error("Unexpected handoff connection");
    const {rows:[r]}=await pool.query("select current_database() as db,current_user as actor,current_setting('listen_addresses') as host");
    if(r.actor!==user || r.db!==pool.options.database || r.host!==pool.options.host)
      throw Error("Unexpected handoff database");
  }
  let stopped=false;
  const stats={passes:0,failures:0};
  async function processBatch(pool,discover,apply){
    const {rows}=await pool.query(discover);
    for(const {id} of rows){
      if(stopped)return;
      try{await pool.query(apply,[id])}catch{stats.failures++}
    }
  }
  async function loop(){
    let failures=0;
    while(!stopped){
      const before=stats.failures;
      try{
        stats.failures+=(await book(ledger,{enabled:true})).failed.length;
        await processBatch(ledger,"select payshap_test.awaiting_dispatch() as id","select payshap_test.dispatch($1)");
        await processBatch(consumer,"select accounting_stub.pending() as id","select accounting_stub.accept($1)");
      }catch{stats.failures++}
      stats.passes++;
      failures=stats.failures===before?0:Math.min(6,failures+1);
      if(!stopped)await wait(Math.min(5000,interval*2**failures));
    }
  }
  const task=loop();
  return {stats,async stop(){stopped=true;await task}};
}
module.exports={startHandoff};
