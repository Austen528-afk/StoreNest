"use strict";
const {setTimeout:wait}=require("node:timers/promises");

// No event or order IDs enter this interface. The private database queue
// discovers committed evidence and arbitrates concurrent claims.
async function startDetector(pool,{interval=50,workers=1,enabled=false}={}) {
  if (!enabled || enabled!==true || process.env.NODE_ENV!=="test" || process.env.VERCEL ||
      pool.options.user!=="ps_detector_fixture" || pool.options.host!=="127.0.0.1" ||
      pool.options.database!=="payshap_synthetic" || !Number.isInteger(interval) ||
      interval<5 || interval>5000 || !Number.isInteger(workers) || workers<1 || workers>24)
    throw Error("Isolated matching configuration required");
  const {rows:[db]}=await pool.query("select current_user as role,current_database() as db,current_setting('listen_addresses') as host");
  if (db.role!==pool.options.user || db.db!==pool.options.database || db.host!==pool.options.host)
    throw Error("Unexpected detector database");
  let stopping=false, failures=0;
  const stats={cycles:0,claims:0,reconnects:0};
  async function cycle() {
    while(!stopping) {
      try {
        await pool.query("select payshap_test.discover()");
        await Promise.all(Array.from({length:workers},async()=>{
          for(let i=0;i<32 && !stopping;i++) {
            const {rows:[{claimed}]}=await pool.query("select payshap_test.process_one() as claimed");
            if(!claimed) break;
            stats.claims++;
          }
        }));
        stats.cycles++;
        failures=0;
      } catch(error) {
        stats.reconnects++;
        if(++failures>=4) {stats.error=error.code || "detector unavailable";break}
      }
      if(!stopping) await wait(Math.min(5000,interval*2**failures));
    }
  }
  const done=cycle();
  return {stats,async stop(){stopping=true;await done;if(stats.error)throw Error(stats.error)}};
}
module.exports={startDetector};
