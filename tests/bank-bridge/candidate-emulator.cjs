"use strict";
const assert=require("node:assert/strict");
const {createHmac,randomBytes}=require("node:crypto");
const {Readable}=require("node:stream");
const {one,issue}=require("../../server/bank-bridge/storage.cjs");
const {connect,drain}=require("../../server/bank-bridge/candidate-worker.cjs");
const {createReceiver}=require("../../server/eft/receiver.cjs");

async function independentEvent(db,reference) {
  const key=randomBytes(32).toString("hex"), now=new Date();
  const ts=Math.floor(now.getTime()/1000).toString();
  const body=JSON.stringify({event_id:"candidate-independent",transaction_id:"candidate-independent",
    provider:"sim-test",account_id:"fixture-account",direction:"credit",reference,amount_cents:3500,
    currency:"ZAR",event_time:now.toISOString(),status:"settled",metadata:{}});
  const signature=createHmac("sha256",Buffer.from(key,"hex")).update("eft-dev-v1\nsim-test\n"+ts+"\n"+body).digest("hex");
  const req=Readable.from([Buffer.from(body)]);
  req.method="POST";req.headers={"content-type":"application/json","x-eft-source":"sim-test","x-eft-timestamp":ts,"x-eft-signature":signature};
  const res={setHeader(){},status(code){this.code=code;return this;},json(){}};
  const session=await db.connect();
  try {
    await session.query("begin");
    await session.query("set local role eft_dev_ingestor");
    await createReceiver({env:{NODE_ENV:"development",EFT_DEV_RECEIVER:"enabled",EFT_DEV_PROVIDER:"sim-test",
      EFT_DEV_ACCOUNT:"fixture-account",EFT_DEV_SIGNING_KEY:key,EFT_DEV_INGEST_TOKEN:"local-fixture"},
      store:(body,time,sig)=>one(session,"select public.ingest_dev_eft_event($1,$2,$3) result",[body,time,sig])})(req,res);
    assert.equal(res.code,201);
    await session.query("commit");
  } finally {await session.query("rollback");session.release();}
}

async function verify({db,admin,stage,adb,launch,waitFor,snapshot,pkg,attempts,dropAck}) {
  const before=await snapshot(db);
  const expected=(await db.query("select id,reference from storenest_private.expected_eft_payments where customer_id=$1",
    ["00000000-0000-4000-8000-000000000101"])).rows[0];
  await adb("shell","pm","clear",pkg);
  const ident=await stage("inspect");
  const dest=await one(admin,"select bridge.approve_destination() result");
  await admin.query("select bridge.bind_destination($1,sha256(convert_to(jsonb_build_array('TEST','TEST','TEST ONLY','TEST')::text,'UTF8')))",[dest]);
  const challenge=await issue(admin,dest,ident.key);
  await stage("enroll",challenge);
  await adb("shell","pm","grant",pkg,"android.permission.POST_NOTIFICATIONS");
  await adb("shell","cmd","notification","allow_listener",pkg+"/za.storenest.bankbridge.BridgeListener");
  const worker=connect();
  try {
    dropAck();
    await stage("notification",{reference:expected.reference});
    await launch();
    const receipt=async()=>(await db.query("select receipt from bridge.evidence where device=$1 and reference=$2",
      [challenge.device,expected.reference])).rows[0]?.receipt;
    await waitFor(async()=>{const id=await receipt();return id && attempts.some(a=>a.receipt===id && a.status===200);},"candidate Android signed replay");
    const id=await receipt();
    const state=await stage("inspect");
    assert.equal(state.counts.acknowledged,1);
    await waitFor(async()=>{
      await Promise.all([drain(worker),drain(worker)]);
      return (await db.query("select 1 from bridge.decisions where receipt=$1",[id])).rowCount===1;
    },"candidate decision");
    const decision=(await db.query("select * from bridge.decisions where receipt=$1",[id])).rows[0];
    assert.equal(decision.state,"detected_awaiting_independent_verification");
    assert.equal(decision.checkout,expected.id);assert.equal(decision.orders.length,2);
    assert.equal(decision.provenance,"synthetic_unverified");
    await admin.query("select bridge.redrive_candidate($1)",[id]);
    await drain(worker,32);
    assert.equal((await db.query("select count(*) from bridge.decisions where checkout=$1",[expected.id])).rows[0].count,"1");
    assert.deepEqual(await snapshot(db),before);
    await independentEvent(db,expected.reference);
    assert.equal((await db.query("select count(*) from storenest_private.eft_dev_payment_claims where payment_id=$1",[expected.id])).rows[0].count,"1");
    await admin.query("select bridge.redrive_candidate($1)",[id]);
    await waitFor(async()=>{await drain(worker,32);return (await db.query("select reason from bridge.decisions where receipt=$1",[id])).rows[0].reason==="checkout_ineligible";},"verified claim respected");
    const verifiedBefore=await snapshot(db);
    await stage("notification",{reference:expected.reference});
    await launch();
    const later=async()=>(await db.query("select receipt from bridge.evidence where device=$1 and reference=$2 and receipt<>$3",
      [challenge.device,expected.reference,id])).rows[0]?.receipt;
    await waitFor(async()=>Boolean(await later()),"fresh notification after verified event");
    const laterReceipt=await later();
    await waitFor(async()=>{
      await drain(worker,32);
      return (await db.query("select reason from bridge.decisions where receipt=$1",[laterReceipt])).rows[0]?.reason==="checkout_ineligible";
    },"independent claim predating new evidence");
    // Hold the first claim transaction open while another connection claims the second
    // receipt. Only these two redrives are due immediately.
    await admin.query("select bridge.redrive_candidate($1)",[id]);
    await admin.query("select bridge.redrive_candidate($1)",[laterReceipt]);
    const left=await worker.connect(), right=await worker.connect();
    try {
      await left.query("begin");
      await right.query("begin");
      const first=(await left.query("select * from bridge.claim_candidates(1)")).rows[0];
      const second=(await right.query("select * from bridge.claim_candidates(1)")).rows[0];
      assert.deepEqual(new Set([first.id,second.id]),new Set([id,laterReceipt]));
      await Promise.all([left.query("commit"),right.query("commit")]);
      await Promise.all([[left,first],[right,second]].map(([client,job])=>
        client.query("select bridge.decide_candidate($1,$2)",[job.id,job.token])));
    } finally {
      await Promise.all([left.query("rollback"),right.query("rollback")]);
      left.release();right.release();
    }
    assert.deepEqual(await snapshot(db),verifiedBefore);
    console.log("PASS: Android notification, signed replay, one candidate, two pending orders; all "+Object.keys(before).length+" financial/application table snapshots unchanged; independent HMAC event claimed the checkout");
  } finally {await worker.end();await adb("shell","cmd","notification","disallow_listener",pkg+"/za.storenest.bankbridge.BridgeListener");}
}
module.exports={verify};
