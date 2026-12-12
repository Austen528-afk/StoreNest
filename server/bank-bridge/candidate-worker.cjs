"use strict";
const {enabled}=require("./storage.cjs");
const {Pool}=require("pg");

function connect(env=process.env) {
  if (!enabled(env) || !env.BRIDGE_MATCH_PASSWORD) throw Error("Disposable Bridge matcher disabled");
  return new Pool({host:"127.0.0.1",port:55432,database:"bridge_step4_dev",user:"bridge_match_local",
    password:env.BRIDGE_MATCH_PASSWORD,max:2,connectionTimeoutMillis:2000,options:"-c statement_timeout=5000"});
}

// One bounded invocation. Each successful decision commits separately. A crash
// leaves the unprocessed portion available again after its leases expire.
async function drain(pool,limit=16) {
  if (!Number.isInteger(limit) || limit<1 || limit>32) throw Error("Invalid candidate batch");
  const {rows}=await pool.query("select * from bridge.claim_candidates($1)",[limit]);
  for (const {id,token} of rows) {
    try {
      await pool.query("select bridge.decide_candidate($1,$2)",[id,token]);
    } catch (error) {
      await pool.query("select bridge.defer_candidate($1,$2)",[id,token]);
      throw error;
    }
  }
  return rows.length;
}
if (require.main===module) (async()=>{
  const pool=connect();
  try { console.log("Candidate batch processed",await drain(pool)); } finally { await pool.end(); }
})().catch(()=>{console.error("Candidate batch failed; unfinished leases remain recoverable");process.exitCode=1;});
module.exports={connect,drain};
