"use strict";
const fs = require("node:fs/promises");
const http = require("node:http");
const { createHmac, randomBytes, randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");

const scenarios = new Set(["correct", "wrong-reference", "wrong-amount", "duplicate", "same-amount",
  "concurrent", "pending", "settled", "reversed", "lifecycle", "invalid-signature", "delayed"]);
const identifier = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const reference = /^[A-Za-z0-9][A-Za-z0-9 /._-]{0,34}$/;
const auditTable = "storenest_private.development_eft_events";

function localOnly(env) {
  if (env.NODE_ENV !== "development" || env.EFT_DEV_SIMULATOR !== "enabled" || env.VERCEL || env.VERCEL_ENV)
    throw new Error("Enable the simulator explicitly in local development.");
}

function batches(plan) {
  const {run, time, scenario, provider, account, ref, cents, secondRef} = plan;
  if (!scenarios.has(scenario) || !Number.isSafeInteger(cents) || cents < 1 ||
      ![provider, account].every(v => typeof v === "string" && identifier.test(v)) ||
      typeof ref !== "string" || !reference.test(ref) || typeof run !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(run) ||
      !Number.isSafeInteger(time) || !Number.isFinite(new Date(time).getTime()))
    throw new Error("Invalid simulator plan or inputs.");
  if (scenario === "same-amount" && (typeof secondRef !== "string" || !reference.test(secondRef) || ref === secondRef))
    throw new Error("Supply two distinct checkout references for same-amount.");
  function credit(index, status = "settled", paymentRef = ref) {
    return {event_id:run+"-e"+index+"-"+status, transaction_id:run+"-t"+index, provider, account_id:account,
      reference:paymentRef, amount_cents:cents, currency:"ZAR", direction:"credit",
      event_time:new Date(time - (scenario === "delayed" ? 3600000 : 0)).toISOString(),
      status, metadata:{synthetic:true, generator:"storenest-eft-simulator", scenario}};
  }
  const event = credit(1);
  switch (scenario) {
    case "wrong-reference": event.reference = (ref.startsWith("TEST-") ? "ALT-" : "TEST-")+run.slice(0,18); break;
    case "wrong-amount": event.amount_cents += cents === Number.MAX_SAFE_INTEGER ? -1 : 1; break;
    case "duplicate": return [[event], [event]];
    case "same-amount": return [[event, credit(2, "settled", secondRef)]];
    case "concurrent": return [[1,2,3,4].map(index => credit(index))];
    case "pending": case "reversed": return [[credit(1,scenario)]];
    case "lifecycle": return ["pending","settled","reversed"].map(status => [credit(1,status)]);
  }
  return [[event]];
}

function auditBody(event, env) {
  // Never inherit libpq service files, host overrides or connection strings.
  if (env.PGHOST !== "127.0.0.1" || !/^\d{1,5}$/.test(env.PGPORT || "") ||
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(env.PGDATABASE || "") ||
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(env.PGUSER || "")) throw new Error("Configure the local audit database.");
  const args = ["-XqAtw","-v","ON_ERROR_STOP=1","-v","provider="+event.provider,"-v","event="+event.event_id];
  return new Promise((resolve,reject) => {
    const child = execFile("psql",args,{timeout:5000,env:{PATH:env.PATH,PGHOST:"127.0.0.1",PGPORT:env.PGPORT,
      PGDATABASE:env.PGDATABASE, PGUSER:env.PGUSER, PGPASSWORD:env.PGPASSWORD || "",
      PGOPTIONS:"-c default_transaction_read_only=on", PGCLIENTENCODING:"UTF8"}},(error,out) => {
      if (error) return reject(new Error("Audit verification unavailable."));
      resolve(out.trimEnd());
    });
    child.stdin.on("error",()=>{}); // execFile reports psql startup/connection errors.
    child.stdin.end("select authenticated_body from "+auditTable+
      " where provider=:'provider' and event_id=:'event' and evidence_type='development' and processing_state='received';\n");
  });
}

function post(event, key) {
  const body = JSON.stringify(event);
  const timestamp = Math.floor(Date.now()/1000).toString();
  const signature = createHmac("sha256", key).update("eft-dev-v1\n"+event.provider+"\n"+timestamp+"\n"+body).digest("hex");
  return new Promise((resolve,reject) => {
    const req = http.request({hostname:"127.0.0.1",port:54332,path:"/api/eft/webhook",method:"POST",agent:false,
      headers:{"content-type":"application/json","content-length":Buffer.byteLength(body),
        "x-eft-source":event.provider,"x-eft-timestamp":timestamp,"x-eft-signature":signature}},
    res => {
      let data="";
      res.setEncoding("utf8");
      res.on("error",reject);
      res.on("data",chunk=>{data+=chunk; if(data.length>2048) res.destroy(new Error("Unexpected receiver response."));});
      res.on("end",()=>{try{resolve({http:res.statusCode,result:JSON.parse(data).result});}catch{reject(new Error("Invalid receiver response."));}});
    });
    req.setTimeout(6000,()=>req.destroy(new Error("Receiver timeout.")));
    req.on("error",reject);
    req.end(body);
  });
}

async function main(args, env=process.env) {
  localOnly(env);
  const [command,file,scenario,ref,amount,secondRef] = args;
  if (!file) throw new Error("Supply a local plan filename.");
  if (command === "prepare") {
    if (!/^\d+$/.test(amount || "")) throw new Error("Supply an amount in integer cents.");
    const plan={run:randomUUID(),time:Date.now(),scenario,ref,cents:Number(amount),secondRef,
      provider:env.EFT_DEV_PROVIDER,account:env.EFT_DEV_ACCOUNT};
    batches(plan);
    await fs.writeFile(file,JSON.stringify(plan)+"\n",{flag:"wx",mode:0o600});
    console.log("Prepared synthetic development scenario "+scenario+".");
    return;
  }
  if (command !== "send" || args.length !== 2) throw new Error("Use prepare or send. See docs/eft-simulator.md.");
  const plan=JSON.parse(await fs.readFile(file,"utf8"));
  const groups=batches(plan);
  if (plan.provider !== env.EFT_DEV_PROVIDER || plan.account !== env.EFT_DEV_ACCOUNT ||
      !/^[0-9a-f]{64}$/.test(env.EFT_DEV_SIGNING_KEY || "")) throw new Error("Development source, account or signing configuration mismatch.");
  const invalid=plan.scenario==="invalid-signature";
  const key=invalid ? randomBytes(32) : Buffer.from(env.EFT_DEV_SIGNING_KEY,"hex");
  // Fail before delivery if we cannot read the configured audit database.
  await auditBody(groups[0][0],env);
  for(const group of groups) {
    await Promise.all(group.map(async event=>{
      const response=await post(event,key);
      const saved=await auditBody(event,env);
      if(invalid && response.http===401 && response.result==="unauthorized" && !saved){
        console.log("Synthetic "+event.event_id+" rejected (HTTP 401); no audit row.");
        return;
      }
      if(invalid || !((response.http===201 && response.result==="stored") || (response.http===200 && response.result==="duplicate")) ||
          saved!==JSON.stringify(event)) throw new Error("Synthetic "+event.event_id+" unverified (HTTP "+response.http+"). Retry the same plan.");
      console.log("Synthetic "+event.event_id+" "+response.result+" (HTTP "+response.http+"); audit verified.");
    }));
  }
}

if (require.main===module) main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={batches,localOnly};
