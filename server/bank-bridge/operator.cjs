"use strict";
const fs=require("node:fs/promises");
const {openPool,one,issue}=require("./storage.cjs");
const {identity}=require("./destination.cjs");
const {UUID,requireValue}=require("./protocol.cjs");

async function verifiedDigest() {
  let size=0;
  const chunks=[];
  for await (const chunk of process.stdin) {
    size+=chunk.length;requireValue(size<=4096);chunks.push(chunk);
  }
  return identity(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks))));
}
async function main([action,...args]) {
  const pool=openPool(["redrive","health"].includes(action)?"review":"admin");
  try {
    let result;
    if (action==="approve-test-destination" && args.length===0) {
      result=await one(pool,"select bridge.approve_verified($1) result",[await verifiedDigest()]);
    } else if (action==="issue" && [3,4].includes(args.length)) {
      const [destination,key,file,device=null]=args;
      const handoff=await fs.open(file,"wx",0o600);
      try {
        const challenge=await issue(pool,destination,key,device);
        await handoff.writeFile(JSON.stringify(challenge));await handoff.sync();
      } finally {await handoff.close();}
      result="Private challenge handoff written";
    } else if (["revoke","redrive"].includes(action) && args.length===1 && UUID.test(args[0])) {
      const sql=action==="revoke"?"select bridge.revoke_device($1) result":"select bridge.request_redrive($1) result";
      result=await one(pool,sql,args);
    } else if (action==="health" && !args.length) {
      result=(await pool.query("select * from bridge.review_health()")).rows[0];
    } else throw Error("Invalid operator action");
    process.stdout.write(JSON.stringify(result)+"\n");
  } finally {await pool.end();}
}
if(require.main===module) main(process.argv.slice(2)).catch(()=>{console.error("Local operator action failed");process.exitCode=1;});
