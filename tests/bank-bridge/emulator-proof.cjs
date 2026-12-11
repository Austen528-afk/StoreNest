"use strict";
// Host-side relay for a disposable emulator. The Android APK has no INTERNET permission.
const {execFileSync}=require("node:child_process");
const assert=require("node:assert/strict");
const {localServer}=require("../../server/bank-bridge/local.cjs");
const {openPool,one,issue}=require("../../server/bank-bridge/storage.cjs");
const P=require("../../server/bank-bridge/protocol.cjs");
const pkg="za.storenest.bankbridge.debug";
function adb(...args){try {return execFileSync("adb",["-e",...args],{encoding:"utf8",timeout:60000,stdio:["ignore","pipe","pipe"]});} catch {throw Error("Emulator signing command failed");}}
function proof(args={}) {
  const flags=Object.entries(args).flatMap(([k,v])=>["-e",k,v]);
  const run=adb("shell","am","instrument","-w","-e","class","za.storenest.bankbridge.ReceiverProofTest",
    ...flags,pkg+".test/androidx.test.runner.AndroidJUnitRunner");
  assert.ok(run.includes("OK (1 test)"),"Android signing fixture failed");
  return JSON.parse(adb("shell","run-as",pkg,"cat","cache/synthetic-proof.json"));
}
async function main(){
  assert.equal(adb("shell","getprop","ro.kernel.qemu").trim(),"1");
  const admin=openPool("admin"), server=localServer();
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  async function post(path,body,headers={}) {
    const r=await fetch("http://127.0.0.1:"+server.address().port+path,{method:"POST",body,
      headers:{"content-type":"application/json",...headers}});
    return {status:r.status,...await r.json()};
  }
  try {
    const dest=await require("./approved-destination.cjs")(admin);
    const identity=proof();
    assert.equal(P.sha(Buffer.from(identity.spki,"base64")),identity.key);
    const ch=await issue(admin,dest,identity.key);
    const fixture=proof(ch);
    assert.equal((await post(P.ENROLL,JSON.stringify({...ch,spki:fixture.spki,proof:fixture.proof}))).status,201);
    const first=await post(P.PATH,fixture.body,fixture.headers);
    assert.equal(first.status,202);
    assert.equal((await post(P.PATH,fixture.body,fixture.headers)).status,401);
    const retry=await post(P.PATH,fixture.body,fixture.retry);
    assert.equal(retry.status,200);assert.equal(first.receipt,retry.receipt);
    console.log("PASS: Android Keystore enrollment 201, Android evidence 202, replay 401, fresh retry 200 with original receipt");
  } finally {
    adb("shell","run-as",pkg,"rm","-f","cache/synthetic-proof.json");
    await new Promise(r=>server.close(r));await admin.end();
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
