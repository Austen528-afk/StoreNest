"use strict";
const assert=require("node:assert/strict"),crypto=require("node:crypto"),http=require("node:http");
const {fork}=require("node:child_process"),{once}=require("node:events");
const {one,issue,openPool}=require("../../../server/bank-bridge/storage.cjs");
const {connect}=require("../../../server/bank-bridge/candidate-worker.cjs");
const {createReceiver}=require("../../../server/bank-bridge/receiver.cjs");
const P=require("../../../server/bank-bridge/protocol.cjs");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function child(action){
  if(action==="lease"){
    const pool=connect(),row=(await pool.query("select * from bridge.claim_candidates(1)")).rows[0];
    return process.send(row,()=>process.exit(0));
  }
  const receiver=createReceiver();
  const server=http.createServer((req,res)=>{
    if(action==="drop" && req.url===P.PATH){
      const end=res.end.bind(res);
      res.end=(data,...args)=>{
        if(res.statusCode!==202) return end(data,...args);
        // Kill the receiver only after accept committed, before returning any receipt bytes.
        setTimeout(()=>process.exit(73),350);
      };
    }
    receiver(req,res);
  });
  server.listen(54336,"127.0.0.1",()=>process.send("ready"));
}
async function recover(db,admin){
  const children=[];
  async function launch(action){
    const p=fork(__filename,[action],{stdio:["ignore","ignore","inherit","ipc"]});children.push(p);
    const reply=await Promise.race([once(p,"message").then(([v])=>v),once(p,"exit").then(()=>{throw Error("Fixture exited before handshake");})]);
    return {p,reply};
  }
  const signed=(key,message)=>crypto.sign("sha256",Buffer.from(message),key).toString("base64");
  const pair=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"}),der=pair.publicKey.export({type:"spki",format:"der"});
  const key=P.sha(der),dest=await require("../approved-destination.cjs")(admin),ch=await issue(admin,dest,key);
  const date=new Date().toISOString(),id=crypto.randomUUID();
  const body=JSON.stringify({version:1,parser_version:1,evidence_id:id,source:"android_notification",bank:"capitec",direction:"credit",currency:"ZAR",amount_cents:2000,reference:null,posted_at:date,captured_at:date});
  const auth=(fingerprint=key,signer=pair.privateKey)=>{
    const ts=String(Math.floor(Date.now()/1000)),nonce=crypto.randomBytes(16).toString("hex");
    return {"x-bridge-device":ch.device,"x-bridge-key":fingerprint,"x-bridge-algorithm":"ES256-DER","x-bridge-timestamp":ts,"x-bridge-nonce":nonce,
      "x-bridge-signature":signed(signer,P.requestMessage(ch.device,fingerprint,ts,nonce,P.sha(body)))};
  };
  const post=(route,data,headers)=>fetch("http://127.0.0.1:54336"+route,{method:"POST",body:data,headers:{"content-type":"application/json",...headers},signal:AbortSignal.timeout(8000)});
  const reviewer=openPool("review"),matcher=connect();
  try{
    const {p}=await launch("drop");
    const proof=signed(pair.privateKey,P.enrollmentMessage(ch.device,dest,key,ch.token));
    assert.equal((await post(P.ENROLL,JSON.stringify({...ch,spki:der.toString("base64"),proof}))).status,201);
    const exit=once(p,"exit"),first=auth(),start=Date.now();
    await assert.rejects(post(P.PATH,body,first));
    assert.equal((await exit)[0],73);
    const receipt=await one(db,"select receipt result from bridge.evidence where device=$1 and evidence_id=$2",[ch.device,id]);
    assert.ok(receipt);await launch("serve");await sleep(1050);
    const retry=auth();
    for(const k of ["x-bridge-signature","x-bridge-nonce","x-bridge-timestamp"])assert.ok(first[k]!==retry[k]);
    const res=await post(P.PATH,body,retry);assert.equal(res.status,200);assert.equal((await res.json()).receipt,receipt);
    const replayMs=Date.now()-start;
    const {reply:abandoned}=await launch("lease");assert.equal(abandoned.id,receipt);
    await Promise.all([1,2,3,4].map(()=>reviewer.query("select bridge.request_redrive($1)",[receipt])));
    assert.equal(await one(db,"select lease result from bridge.queue where receipt=$1",[receipt]),abandoned.token);
    const remaining=await one(db,"select greatest(0,extract(epoch from due-clock_timestamp())*1000)::int result from bridge.queue where receipt=$1",[receipt]);
    await sleep(remaining+100);
    const reclaimed=(await matcher.query("select * from bridge.claim_candidates(1)")).rows[0];
    assert.equal(reclaimed.id,receipt);assert.notEqual(abandoned.token,reclaimed.token);
    assert.equal(await one(matcher,"select bridge.decide_candidate($1,$2) result",[receipt,abandoned.token]),"stale_lease");
    assert.equal(await one(matcher,"select bridge.decide_candidate($1,$2) result",[receipt,reclaimed.token]),"review_required");
    const next=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"});
    const nextDer=next.publicKey.export({format:"der",type:"spki"}),nextKey=P.sha(nextDer);
    const rotate=await issue(admin,dest,nextKey,ch.device);
    const rotateBody=JSON.stringify({...rotate,spki:nextDer.toString("base64"),
      proof:signed(next.privateKey,P.enrollmentMessage(ch.device,dest,nextKey,rotate.token))});
    const inFlight=Array.from({length:12},()=>post(P.PATH,body,auth()));
    const rotated=await post(P.ENROLL,rotateBody);
    assert.equal(rotated.status,201);
    const race=await Promise.all(inFlight);
    assert.ok(race.every(r=>[200,401].includes(r.status)));
    assert.equal((await post(P.PATH,body,auth())).status,401);
    const nextAuth=()=>auth(nextKey,next.privateKey);
    const replay=nextAuth();
    assert.equal((await post(P.PATH,body,replay)).status,200);
    assert.equal((await post(P.PATH,body,replay)).status,401);
    const revoking=Array.from({length:12},()=>post(P.PATH,body,nextAuth()));
    await admin.query("select bridge.revoke_device($1)",[ch.device]);
    const revoked=await Promise.all(revoking);
    assert.ok(revoked.every(r=>[200,401].includes(r.status)));
    assert.equal((await post(P.PATH,body,nextAuth())).status,401);
    assert.equal(await one(db,"select count(*)::int result from bridge.evidence where device=$1",[ch.device]),1);
    return {rotationRaceRequests:race.length,revocationRaceRequests:revoked.length,nonceReplayRejected:true,receiverCrashAfterCommit:true,delayBeforeCrashMs:350,replayMs,receipts:1,duplicateReceipts:0,workerExitAfterClaim:true,leaseRemainingMs:remaining,concurrentRedrives:4,staleCompletionsRejected:1};
  }finally{for(const p of children)if(p.exitCode===null)p.kill();await matcher.end();await reviewer.end();}
}
if(require.main===module)child(process.argv[2]).catch(()=>process.exit(1));
module.exports={recover};
