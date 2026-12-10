"use strict";
const {openPool,one,issue} = require("./storage.cjs");
const {UUID,requireValue} = require("./protocol.cjs");
async function main([action,...args]) {
  const pool=openPool("admin");
  try {
    let result;
    if (action==="approve-test-destination" && !args.length)
      result=await one(pool,"select bridge.approve_destination() result");
    else if (action==="issue" && (args.length===2 || args.length===3)) result=await issue(pool,...args);
    else if (action==="revoke" && args.length===1) {
      requireValue(UUID.test(args[0]));
      result=await one(pool,"select bridge.revoke_device($1) result",args);
    } else throw Error("invalid operation");
    process.stdout.write(JSON.stringify(result)+"\n");
  } finally { await pool.end(); }
}
if (require.main===module) main(process.argv.slice(2)).catch(()=>{console.error("Local operator action failed");process.exitCode=1;});
