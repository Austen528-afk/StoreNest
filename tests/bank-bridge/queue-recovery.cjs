"use strict";
// CI owns both ends. Android's client performs normal TLS and IP SAN verification over adb reverse.
const assert=require("node:assert/strict");
const {promisify}=require("node:util");
const exec=promisify(require("node:child_process").execFile);
const https=require("node:https");
const fs=require("node:fs");
const {Pool}=require("../../server/bank-bridge/node_modules/pg");
const {createReceiver}=require("../../server/bank-bridge/receiver.cjs");
const {openPool,one,issue}=require("../../server/bank-bridge/storage.cjs");
const pkg="za.storenest.bankbridge.lab",component=pkg+"/za.storenest.bankbridge.BridgeActivity";
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function adb(...args){try { return (await exec("adb",["-e",...args],{timeout:150000})).stdout.trim(); } catch { throw Error("Emulator command failed"); }}
async function waitFor(check,label,timeout=240000){
  const end=Date.now()+timeout;
  do {if(await check())return;await delay(1500);}while(Date.now()<end);
  throw Error("Timed out waiting for "+label);
}
async function stage(stage,args={}){
  const flags=Object.entries({stage,...args}).flatMap(([k,v])=>["-e",k,String(v)]);
  const out=await adb("shell","am","instrument","-w","-e","class","za.storenest.bankbridge.QueueRecoveryTest",...flags,
    pkg+".test/androidx.test.runner.AndroidJUnitRunner");
  assert.ok(out.includes("OK (1 test)"),"Android instrumentation stage failed: "+stage);
  return JSON.parse(await adb("shell","run-as",pkg,"cat","cache/lab-state.json"));
}
async function launch(){await adb("shell","am","start","-W","-n",component);}
async function network(on){
  await adb("shell","cmd","connectivity","airplane-mode",on?"disable":"enable");
  for(const type of ["wifi","data"])await adb("shell","svc",type,on?"enable":"disable");
  await delay(2000);
}
async function reboot(){
  await adb("reboot");await adb("wait-for-device");
  await waitFor(async()=>await adb("shell","getprop","sys.boot_completed")==="1","emulator boot");
  await adb("shell","input","keyevent","82");await adb("shell","wm","dismiss-keyguard");
  await adb("reverse","tcp:54335","tcp:54335");
}
async function snapshot(db){
  const rows=(await db.query("select schemaname,tablename from pg_tables where schemaname in ('public','private','storenest_private') order by 1,2")).rows;
  assert.ok(rows.some(x=>x.tablename==="eft_dev_payment_claims"));
  const result={};
  for(const t of rows){
    const name=[t.schemaname,t.tablename].map(x=>'"'+x.replaceAll('"','""')+'"').join(".");
    result[name]=(await db.query("select md5(coalesce(string_agg(j,'' order by j),'')) h from (select to_jsonb(t)::text j from "+name+" t) s")).rows[0].h;
  }
  return result;
}
async function queueHealth(){
  const probe=await exec("python3",["checks/quarantine_count.py","--health"],{timeout:20000});
  return JSON.parse(probe.stdout);
}
async function main(){
  assert.equal(await adb("shell","getprop","ro.kernel.qemu"),"1");
  await adb("install","-r","app/build/outputs/apk/debug/app-debug.apk");
  await adb("install","-r","app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk");
  const admin=openPool("admin"), db=new Pool({host:"127.0.0.1",port:55432,database:"bridge_step4_dev",
    user:"postgres",password:process.env.BRIDGE_TEST_PG_PASSWORD});
  const before=await snapshot(db), receiver=createReceiver(), skewed=createReceiver({now:()=>Date.now()+600000});
  const attempts=[];let fault="",faultAt=0;
  const tls=https.createServer({key:fs.readFileSync(process.env.BRIDGE_LAB_DIR+"/key.pem"),
    cert:fs.readFileSync(process.env.BRIDGE_LAB_DIR+"/cert.pem")},(req,res)=>{
    if(req.url.endsWith("/evidence")){
      const a={nonce:req.headers["x-bridge-nonce"],sig:req.headers["x-bridge-signature"],ts:req.headers["x-bridge-timestamp"],at:Date.now()};
      attempts.push(a);
      const current=fault;
      // Clock skew persists across process death and retries until the operator corrects it.
      if(!["409","malformed","skew"].includes(current)) fault="";
      const end=res.end.bind(res);
      res.end=(data,...rest)=>{
        a.status=res.statusCode;
        if(data){const reply=JSON.parse(data);a.receipt=reply.receipt;a.id=reply.evidence_id;a.digest=reply.body_sha256;}
        if(current==="lost" && res.statusCode===202){res.destroy();return res;}
        if(current==="malformed" && [200,202].includes(res.statusCode))return end('{"receipt":"invalid"}');
        return end(data,...rest);
      };
      if(current==="unavailable"){req.resume();req.socket.destroy();return;}
      if(current==="skew"){skewed(req,res);return;}
      if(current==="409"){req.resume();res.statusCode=409;res.end("{}");return;}
      if(current==="429" || current==="503"){
        faultAt=Date.now();req.resume();res.statusCode=Number(current);res.setHeader("Retry-After","12");res.end("{}");return;
      }
    }
    receiver(req,res);
  });
  await new Promise(r=>tls.listen(54335,"127.0.0.1",r));
  try{
    await adb("reverse","tcp:54335","tcp:54335");
    await stage("revocationRace");
    console.log("PASS: Room revokes 2 with an outstanding lease and 1 after the prior ACK is durable");
    await stage("migration");await stage("faults");
    console.log("PASS: historical v2 body backfill and stale lease fencing");
    await network(false);
    const capacity=await stage("seed",{count:1000});
    assert.equal(capacity.network,false);assert.equal(capacity.counts.queued,1000);
    await adb("shell","am","force-stop",pkg);await launch();
    const afterKill=await stage("inspect");assert.equal(afterKill.hash,capacity.hash);
    await reboot();
    const afterBoot=await stage("inspect");assert.equal(afterBoot.hash,capacity.hash);assert.equal(afterBoot.counts.queued,1000);
    console.log("PASS: 1000 exact Room identities/bodies survived process restart and emulator reboot; failed write retained no partial row");
    // Discard only the disposable capacity-test sandbox before creating the independent delivery cohort.
    await adb("shell","pm","clear",pkg);await network(true);
    const ident=await stage("inspect");
    const dest=await require("./approved-destination.cjs")(admin), ch=await issue(admin,dest,ident.key);
    await stage("enroll",ch);
    const count=async()=>Number((await db.query("select count(*) n from bridge.evidence where device=$1",[ch.device])).rows[0].n);
    await network(false);
    const offline=await stage("seed",{count:40});assert.equal(offline.network,false);assert.equal(offline.counts.queued,40);
    const leased=await stage("lease");assert.ok(leased.leaseId);
    await adb("shell","am","force-stop",pkg);await launch();fault="lost";await reboot();
    assert.equal(await count(),0);await network(true);
    let lastProgress = "";
    try {
      await waitFor(async()=>{
        const committed = await count();
        const responses = {};
        for (const attempt of attempts) {
          const code = attempt.status || "disconnected";
          responses[code] = (responses[code] || 0) + 1;
        }
        const progress = JSON.stringify({generated:40,queuedOffline:40,requests:attempts.length,committed,responses});
        if (progress !== lastProgress) console.log("Reconnect",progress);
        lastProgress = progress;
        return committed===40 && attempts.some(a=>a.status===200);
      },"automatic drain of 40 and lost-ACK replay");
    } catch (error) {
      const jobs = await adb("shell","dumpsys","jobscheduler","-a",pkg);
      console.error(jobs.split("\n").filter(line=>/Required constraints:|Satisfied constraints:|Unsatisfied constraints:|Standby bucket:|Ready:/.test(line)).slice(-45).join("\n"));
      const reverse = await adb("reverse","--list");
      const local = await stage("inspect");
      console.error("Timeout state",JSON.stringify({counts:local.counts,network:local.network,
        enrollment:local.enrollment,error:local.error,loopbackForward:reverse.includes("tcp:54335 tcp:54335")}));
      throw error;
    }
    await waitFor(async()=>(await queueHealth()).acknowledged===40,"40 durable Room acknowledgments");
    const done=await stage("inspect");assert.equal(done.counts.acknowledged,40);assert.equal(done.hash,offline.hash);
    const retry=attempts.find(a=>a.status===200),first=attempts.find(a=>a.id===retry.id && a.status===202);
    const saved = await stage("inspect",{receiptFor:retry.id});
    assert.equal(saved.receiptForLost,first.receipt);
    assert.equal(retry.digest,first.digest);assert.equal(retry.receipt,first.receipt);
    assert.ok(retry.sig!==first.sig && retry.nonce!==first.nonce,"Retry authentication must be fresh");
    assert.notEqual(retry.ts,first.ts);
    const q=await db.query("select count(*) n from bridge.queue q join bridge.evidence e using(receipt) where e.device=$1",[ch.device]);
    assert.equal(Number(q.rows[0].n),40);
    console.log("PASS: offline 40, abandoned lease, restart/reboot/unlock, reconnect, automatic WorkManager drain; lost ACK preserved bytes and receipt with fresh authentication");
    for(const kind of ["503","429","unavailable","malformed"]){
      fault=kind;const expected=(await count())+1;const start=attempts.length;
      await stage("seed",{count:1});await launch();
      await waitFor(async()=>await count()===expected,kind+" recovery");
      await waitFor(async()=>{
        const health=await queueHealth();
        return kind==="malformed" ? health.quarantined===1 : health.acknowledged===expected;
      },kind+" durable Room result");
      const state=await stage("inspect");
      if(kind==="malformed")assert.equal(state.counts.quarantined,1,"malformed ACK quarantine");
      else {if(kind!=="unavailable")assert.ok(attempts[start+1].at-faultAt>=12000);assert.equal(state.counts.acknowledged,expected);}
    }
    fault="409";await stage("seed",{count:1});await launch();
    await waitFor(async()=>attempts.at(-1)?.status===409 && (await queueHealth()).quarantined===2,"durable conflict quarantine");
    fault="";
    assert.equal((await stage("inspect")).counts.quarantined,2);
    async function checkAuthenticationHold(label){
      const start=attempts.length;
      await stage("seed",{count:1});
      await launch();
      let previous="";
      await waitFor(async()=>{
        const health=await queueHealth();
        const statuses=attempts.slice(start).map(a=>a.status);
        const progress=JSON.stringify({health,statuses});
        if(progress!==previous) console.log(label,progress);
        previous=progress;
        return statuses.includes(401) && health.enrollment==="auth_review";
      },label);
      assert.equal((await stage("inspect")).enrollment,"auth_review",label);
    }
    fault="skew";
    await checkAuthenticationHold("clock skew rejection");
    assert.equal(await count(),44,"skewed uploads must not commit");
    // Force the server-commit / missing-local-ACK window before revocation.
    // Instrumentation restarts the app, so poll a read-only copy until Room has the receipt.
    const recoveryStart=attempts.length;
    fault="lost";
    await stage("resume");
    await launch();
    await waitFor(async()=>await count()===45 && attempts.slice(recoveryStart).some(a=>a.status===202),"manual clock recovery");
    const committed=attempts.slice(recoveryStart).find(a=>a.status===202);
    assert.ok(committed?.receipt && committed.id,"clock recovery must commit a new receipt");
    console.log("Clock recovery after server commit",JSON.stringify(await queueHealth()));
    await waitFor(async()=>{
      const counts=await queueHealth();
      return counts.acknowledged===44 && counts.quarantined===2;
    },"44 durable acknowledgments and 2 quarantines before revocation");
    const replay=attempts.slice(recoveryStart).find(a=>a.id===committed.id && a.status===200);
    assert.equal(replay?.receipt,committed.receipt,"clock recovery replay must return original receipt");
    const recovered=await stage("inspect",{receiptFor:committed.id});
    assert.equal(recovered.receiptForLost,committed.receipt,"clock recovery receipt in Room");
    assert.equal(recovered.size,46,"pre-revocation queue size");
    assert.equal(recovered.counts.acknowledged,44,"pre-revocation acknowledgments");
    assert.equal(recovered.counts.quarantined,2,"pre-revocation quarantines");
    console.log("Before revocation",JSON.stringify(recovered.counts));
    await one(admin,"select bridge.revoke_device($1) result",[ch.device]);
    await checkAuthenticationHold("revoked device authentication hold");
    const blocked=await stage("revoke");
    console.log("After revocation",JSON.stringify(blocked.counts));
    assert.equal(blocked.counts.revoked,1,"only the post-revocation seed should be blocked");
    assert.equal(blocked.counts.acknowledged,44,"revocation must preserve acknowledged rows");
    assert.equal(blocked.counts.quarantined,2,"revocation must preserve quarantined rows");
    assert.equal(await count(),45);
    const after=await snapshot(db);
    assert.deepEqual(after,before);
    console.log("Unchanged PostgreSQL table snapshots",JSON.stringify(after));
    console.log("PASS: 503 and 429 backoff, malformed ACK quarantine, revoked device/authentication hold and financial/EFT table isolation");
    await require("./candidate-emulator.cjs").verify({db,admin,stage,adb,launch,waitFor,snapshot,pkg,attempts,
      dropAck:()=>{fault="lost";}});
  }finally{await network(true);await new Promise(r=>tls.close(r));await receiver.close();await skewed.close();await db.end();await admin.end();}
}
module.exports={adb,stage,waitFor,launch,snapshot,pkg};
if(require.main===module) main().catch(e=>{
  console.error(e.message);
  console.error(e.stack?.split("\n").filter(line=>line.includes("queue-recovery.cjs:")).join("\n"));
  process.exitCode=1;
});
