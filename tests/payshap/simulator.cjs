"use strict";
// StoreNest synthetic provider only. The only public operation creates its own
// disposable cluster and receiver. No endpoint, credentials or raw input options.
const assert = require("node:assert/strict");
const {randomUUID:uuid,generateKeyPairSync,sign} = require("node:crypto");
const http = require("node:http");
const {setTimeout:wait} = require("node:timers/promises");
const {AUDIENCE,PATH} = require("../../server/payshap/transaction-test.cjs");
const {startReceiver} = require("../../server/payshap/receiver-test.cjs");
const cluster = require("./cluster.cjs");
const fixtures = require("./fixtures.cjs");
const groups = ["all","credits","lifecycle","mismatch","recovery"];

function preflight(options,env=process.env) {
  const unsafe = Object.keys(env).some(k=>
    /^(VERCEL|SUPABASE|PAYSHAP|DATABASE_URL|POSTGRES|RECEIVER_URL|SIGNING_KEY|PG(?!_BIN$))/i.test(k));
  if (env.NODE_ENV!=="test" || unsafe ||
      !options || Object.getPrototypeOf(options)!==Object.prototype ||
      Reflect.ownKeys(options).some(k=>!["group","delaySeconds"].includes(k)))
    throw Error("Isolated StoreNest test configuration required");
  const {group="all",delaySeconds=300}=options;
  if (!groups.includes(group) || !Number.isInteger(delaySeconds) || delaySeconds<1 || delaySeconds>86400)
    throw Error("Invalid scenario group or delay");
  return {group,delaySeconds};
}

function transport(url,wire,lose) {
  const target=new URL(url);
  if (target.origin!=="http://127.0.0.1:"+target.port || !target.port ||
      target.href!==target.origin+PATH) throw Error("Invalid test receiver");
  return new Promise((resolve,reject)=>{
    // A dedicated direct agent, literal IPv4 address and no redirect handling.
    const req=http.request({hostname:"127.0.0.1",port:Number(target.port),method:"POST",
      agent:new http.Agent({keepAlive:false}),path:PATH,headers:wire.headers},response=>{
      if (lose && response.statusCode===200) {
        // Commit has completed. Discard the response before parsing its receipt.
        response.destroy();
        resolve({status:"lost"});
        return;
      }
      let body="";
      response.setEncoding("utf8");
      response.on("data",chunk=>{ body+=chunk; if (body.length>1024) response.destroy(); });
      response.once("error",reject);
      response.once("end",()=>{
        try {
          const status=response.statusCode;
          if (status>=300 && status<400) return resolve({status:"redirect-blocked"});
          const result=JSON.parse(body);
          if (status===200) {
            assert.match(result.receiptId,/^[a-f0-9-]{36}$/);
            assert(Number.isFinite(Date.parse(result.receivedAt)));
            resolve({status,receipt:result.receiptId,receivedAt:result.receivedAt});
          } else resolve({status});
        } catch(error) {reject(error)}
      });
    });
    req.setTimeout(7500,()=>req.destroy(Object.assign(Error("timeout"),{code:"ETIMEDOUT"})));
    req.once("error",error=>{
      if (["ECONNREFUSED","ECONNRESET","ETIMEDOUT"].includes(error.code))
        resolve({status:"offline"});
      else reject(error);
    });
    req.end(wire.raw);
  });
}

async function withProvider(pool,run) {
  const key=generateKeyPairSync("ed25519");
  const wrong=generateKeyPairSync("ed25519");
  const notificationKey=generateKeyPairSync("ed25519");
  const issuer="storenest-synthetic";
  const entry={provider:"fixture-a",environment:"test",active:true,publicKey:key.publicKey};
  const trust=new Map([[issuer,new Map([["active",entry],
    ["outside",{...entry,environment:"production",publicKey:wrong.publicKey}]])]]);
  trust.get(issuer).set("notice",{...entry,publicKey:notificationKey.publicKey});
  let server;
  const start=async()=>{server=await startReceiver({pool,environment:"test",trust})};
  await start();
  function signed(raw,mode,nonce) {
    const kid=["notice","outside"].includes(mode)?mode:"active";
    const stamp=String(Math.floor(Date.now()/1000));
    const context=[AUDIENCE,"POST",PATH,issuer,kid,stamp,nonce,""].join("\n");
    const privateKey=mode==="notice"?notificationKey.privateKey:
      ["outside","invalid"].includes(mode)?wrong.privateKey:key.privateKey;
    return {raw,headers:{"content-type":"application/json","x-ps-issuer":issuer,"x-ps-key":kid,
      "x-ps-time":stamp,"x-ps-nonce":nonce,
      "x-ps-signature":sign(null,Buffer.from(context+raw),privateKey).toString("base64url")}};
  }
  async function deliver(event,{mode,nonce=uuid(),recover}={}) {
    const raw=JSON.stringify(event);
    const trace=[];
    for (let i=0;i<3;i++) {
      const wire=signed(raw,mode,i===0?nonce:uuid());
      const result=await transport(server.url,wire,mode==="lost" && i===0);
      trace.push(result);
      if (!["offline","lost",503].includes(result.status)) return trace;
      if (i===2) return [...trace,{status:"exhausted"}];
      if (recover) await recover(i);
      await wait(25*2**i);
    }
  }
  const restart=async()=>{await server.close();await start()};
  async function unavailable(event,exhaust) {
    await server.close();
    let down=true;
    const restore=async()=>{await start();down=false};
    try {return await deliver(event,{recover:exhaust?null:restore})}
    finally {if(down) await restore()}
  }
  try {return await run({deliver,restart,unavailable})}
  finally {await server.close()}
}

// Negative controls use the same startup checks before opening any sockets.
// No synthetic transaction is sent to the redirect sentinel.
async function controls(report) {
  const record=(scenario,value)=>report.scenarios.push({scenario,order:null,transactionIds:[],
    eventIds:[],expected:[value],actual:[value],stored:0,uniqueReceipts:0,receipts:[],
    before:null,after:null,pass:true});
  for(const [name,env,opt] of [
    ["production-configuration",{NODE_ENV:"production"}],
    ["deployment",{VERCEL:"1"}],
    ["database-override",{DATABASE_URL:"postgres://example.invalid"}],
    ["host-override",{PGHOST:"example.invalid"}],
    ["receiver-override",{PAYSHAP_RECEIVER_URL:"https://example.invalid"}],
    ["external-url",{},{url:"https://example.invalid"}],
    ["external-key",{},{privateKey:"untrusted"}],
    ["customer-input",{},{customer:"untrusted"}],
    ["account-input",{},{account:"untrusted"}]
  ]) {
    assert.throws(()=>preflight(opt||{},{NODE_ENV:"test",...env}),/Isolated/);
    record(name,"blocked-before-start");
  }
  let hits=0;
  const sentinel=http.createServer((req,res)=>{
    hits++;
    res.writeHead(307,{Location:"/must-not-follow"});
    res.end();
  });
  await new Promise((resolve,reject)=>sentinel.once("error",reject).listen(0,"127.0.0.1",resolve));
  try {
    const probe=await transport("http://127.0.0.1:"+sentinel.address().port+PATH,{headers:{},raw:""});
    assert.equal(probe.status,"redirect-blocked");
    assert.equal(hits,1);
    record("redirect",probe.status);
  } finally {await new Promise(resolve=>sentinel.close(resolve))}
}

async function simulate(options={}) {
  const {scenarios}=require("./simulator-cases.cjs");
  const config=preflight(options);
  const report={provider:"StoreNest synthetic provider",...config,scenarios:[]};
  if(config.group==="all") await controls(report);
  await cluster(async(db,backend,ingest)=>{
    const fixture=await fixtures(db,backend);
    await withProvider(ingest,provider=>scenarios(fixture,provider,report));
  },{receiver:true,report:info=>{report.database=info.version.split(" on ")[0]}});
  report.passed=report.scenarios.every(s=>s.pass) && report.scenarios.length>0;
  return report;
}
// Only the isolated test runner can opt into the additional migration.
async function matchingFixture(run) {
  preflight({});
  await cluster((db,backend,ingest,detector)=>
    withProvider(ingest,provider=>run(db,backend,detector,provider)),
    {receiver:true,matching:true});
}
async function accountingFixture(run) {
  preflight({});
  await cluster((db,backend,ingest,detector,ledger)=>
    withProvider(ingest,provider=>run(db,backend,detector,provider,ledger)),
    {receiver:true,matching:true,accounting:true});
}
async function handoffFixture(run) {
  preflight({});
  await cluster((db,backend,ingest,detector,ledger,consumer)=>
    withProvider(ingest,provider=>run(db,backend,detector,provider,ledger,consumer)),
    {receiver:true,matching:true,accounting:true,handoff:true});
}
module.exports={simulate,matchingFixture,accountingFixture,handoffFixture};
if (require.main===module) {
  const [group="all",delay="300",...extra]=process.argv.slice(2);
  if (extra.length || !/^\d+$/.test(delay)) {
    console.error("Usage: NODE_ENV=test node tests/payshap/simulator.cjs [all|credits|lifecycle|mismatch|recovery] [1..86400]");
    process.exitCode=1;
  } else simulate({group,delaySeconds:Number(delay)}).then(report=>{
    console.log(JSON.stringify(report,null,2));
    if (!report.passed) process.exitCode=1;
  }).catch(error=>{
    console.error("Synthetic run stopped:",error.code || error.message);
    process.exitCode=1;
  });
}
