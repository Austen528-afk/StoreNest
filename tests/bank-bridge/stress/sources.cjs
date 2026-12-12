"use strict";
const crypto=require("node:crypto"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os");
const exec=require("node:util").promisify(require("node:child_process").execFile);
const assert=require("node:assert/strict");
const P=require("../../../server/bank-bridge/protocol.cjs");
const {issue}=require("../../../server/bank-bridge/storage.cjs");
const {adb,stage,pkg}=require("../queue-recovery.cjs");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function android(admin) {
  assert.equal(await adb("shell","getprop","ro.kernel.qemu"),"1");
  await adb("install","-r","app/build/outputs/apk/debug/app-debug.apk");
  await adb("install","-r","app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk");
  await adb("reverse","tcp:54335","tcp:54335");
  const pressure=await adb("shell","am","instrument","-w","-e","class","za.storenest.bankbridge.BurstTest#storagePressure",
    pkg+".test/androidx.test.runner.AndroidJUnitRunner");
  assert.ok(pressure.includes("OK (1 test)"),"Android SQLite pressure test failed: "+pressure.slice(-800));
  const storagePressure=JSON.parse(await adb("shell","run-as",pkg,"cat","cache/pressure-result.json"));
  const dest=await require("../approved-destination.cjs")(admin), ident=await stage("inspect");
  const binding=await issue(admin,dest,ident.key);
  await stage("enroll",binding);
  await adb("shell","pm","grant",pkg,"android.permission.POST_NOTIFICATIONS");
  await adb("shell","cmd","notification","allow_listener",pkg+"/za.storenest.bankbridge.BridgeListener");
  return {devices:[binding.device],storagePressure,async send(plan){
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bridge-burst-"));
    try {
      const name=path.join(dir,"plan.json");
      await fs.writeFile(name,JSON.stringify(plan.map(({reference,cents})=>({reference,cents}))),{mode:0o600});
      await adb("push",name,"/data/local/tmp/bridge-plan.json");
      await adb("shell","cat /data/local/tmp/bridge-plan.json | run-as "+pkg+" tee cache/burst-plan.json >/dev/null");
      const clockBefore=Date.now(),guest=Number(await adb("shell","date","+%s%3N")),clockAfter=Date.now();
      assert.ok(Number.isFinite(guest));
      const offset=Math.round((clockBefore+clockAfter)/2-guest);
      const out=await exec("adb",["-e","shell","am","instrument","-w","-e","class","za.storenest.bankbridge.BurstTest#measure",
        pkg+".test/androidx.test.runner.AndroidJUnitRunner"],{timeout:260000+plan.length*1600});
      assert.ok(out.stdout.includes("OK (1 test)"),"Android burst instrumentation failed: "+out.stdout.slice(-850));
      const result=JSON.parse((await exec("adb",["-e","shell","run-as",pkg,"cat","cache/burst-result.json"],{maxBuffer:8000000})).stdout);
      for(const r of result.rows){
        r.capture=r.capture.map(t=>t+offset);r.attempts=r.attempts.map(t=>t+offset);if(r.ack)r.ack+=offset;
      }
      return {...result,clockOffsetMs:offset,clockRoundTripMs:clockAfter-clockBefore};
    }finally{await fs.rm(dir,{recursive:true,force:true});}
  }};
}
async function host(admin,port,devices,concurrency) {
  const keys=[];
  const post=async(route,body,headers={})=>{
    const res=await fetch("http://127.0.0.1:"+port+route,{method:"POST",headers:{"content-type":"application/json",...headers},body,signal:AbortSignal.timeout(10000)});
    return {code:res.status,after:Number(res.headers.get("Retry-After")||0),...await res.json()};
  };
  const dest=await require("../approved-destination.cjs")(admin);
  for(let i=0;i<devices;i++){
    const pair=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"});
    const der=pair.publicKey.export({type:"spki",format:"der"}), key=P.sha(der);
    const c=await issue(admin,dest,key);
    const sign=message=>crypto.sign("sha256",Buffer.from(message),pair.privateKey).toString("base64");
    const e={...c,spki:der.toString("base64"),proof:sign(P.enrollmentMessage(c.device,dest,key,c.token))};
    assert.equal((await post(P.ENROLL,JSON.stringify(e))).code,201);keys.push({device:c.device,key,sign});
  }
  let pauseUntil=0;
  return {devices:keys.map(k=>k.device),async send(plan){
    const rows=[],offered=Date.now();let cursor=0;
    await Promise.all(Array.from({length:concurrency},async()=>{
      while(cursor<plan.length){
        const index=plan.length-1-cursor++, item=plan[index],id=crypto.randomUUID(),identity=keys[index%devices];
        const generated=offered, time=new Date(generated).toISOString(),attempts=[];
        const body=JSON.stringify({version:1,parser_version:1,evidence_id:id,amount_cents:item.cents,reference:item.reference==="-"?null:item.reference,
          source:"android_notification",bank:"capitec",direction:"credit",currency:"ZAR",posted_at:time,captured_at:time});
        const digest=P.sha(body);
        for(;;){
          if(Date.now()-generated>600000)throw Error("Host delivery deadline");
          if(Date.now()<pauseUntil)await sleep(pauseUntil-Date.now());
          const now=Date.now(),ts=String(Math.floor(now/1000)),nonce=crypto.randomBytes(16).toString("hex");
          attempts.push(now);
          const res=await post(P.PATH,body,{"x-bridge-device":identity.device,"x-bridge-key":identity.key,"x-bridge-algorithm":"ES256-DER",
            "x-bridge-timestamp":ts,"x-bridge-nonce":nonce,"x-bridge-signature":identity.sign(P.requestMessage(identity.device,identity.key,ts,nonce,digest))});
          if(res.code===429){pauseUntil=Math.max(pauseUntil,Date.now()+1000*Math.max(1,res.after));continue;}
          assert.equal(res.code,202);assert.equal(res.body_sha256,digest);assert.equal(res.evidence_id,id);
          rows.push({index,id,digest,receipt:res.receipt,attempts,attemptCount:attempts.length,generated,ack:Date.now(),state:"acknowledged"});break;
        }
      }
    }));
    return {posted:plan.length,rows};
  }};
}
module.exports={android,host,sleep};
