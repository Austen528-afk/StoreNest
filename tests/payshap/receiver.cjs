"use strict";
// Real loopback HTTP and disposable PostgreSQL. These are individual test vectors only.
const assert=require("node:assert/strict");
const http=require("node:http");
const {randomUUID:uuid,generateKeyPairSync,sign,createHash}=require("node:crypto");
const {setTimeout:wait}=require("node:timers/promises");
const {startReceiver}=require("../../server/payshap/receiver-test.cjs");
const {AUDIENCE,PATH}=require("../../server/payshap/transaction-test.cjs");
const cluster=require("./cluster.cjs");
const fixtures=require("./fixtures.cjs");
const seconds=()=>Math.floor(Date.now()/1000);
const pair=()=>generateKeyPairSync("ed25519");
const old=pair(),rotated=pair(),outside=pair();
function envelope(payload,{issuer="fixture",kid="one",time=seconds(),nonce=uuid(),key=old.privateKey,
    audience=AUDIENCE,path=PATH,method="POST"}={}) {
  const raw=typeof payload==="string"?payload:JSON.stringify(payload);
  const context=[audience,method,path,issuer,kid,time,nonce,""].join("\n");
  const signature=sign(null,Buffer.from(context+raw),key).toString("base64url");
  return {raw,headers:{"content-type":"application/json","x-ps-issuer":issuer,
    "x-ps-key":kid,"x-ps-time":String(time),"x-ps-nonce":nonce,"x-ps-signature":signature}};
}
async function main(db,backend,pool) {
  const {query,one,order,open,read,dest,rotate}=await fixtures(db,backend);
  const pending=await open(await order());
  const trust=new Map([["fixture",new Map()]]);
  const keys=trust.get("fixture");
  const entry=({publicKey})=>({publicKey,environment:"test",provider:"fixture-a",active:true});
  keys.set("one",entry(old));
  keys.set("outside",{...entry(outside),environment:"production"});
  const config={pool,environment:"test",trust};
  assert.equal(process.env.NODE_ENV,"test","Run only with NODE_ENV=test");
  await assert.rejects(startReceiver({...config,environment:"production"}));
  await assert.rejects(startReceiver({...config,pool:backend}));
  process.env.NODE_ENV="production";
  try {await assert.rejects(startReceiver(config))} finally {process.env.NODE_ENV="test"}
  let receiver=await startReceiver(config);
  const event=(patch={})=>{
    const stamp=new Date().toISOString();
    return {schemaVersion:1,eventId:uuid(),environment:"test",provider:"fixture-a",
      transactionId:uuid(),type:"credit",direction:"incoming",status:"confirmed",
      reference:pending.reference,amountCents:24950,currency:"ZAR",destinationId:dest,
      destinationVersion:1,occurredAt:stamp,providerAt:stamp,...patch};
  };
  const packet=payload=>envelope(payload,{kid:"two",key:rotated.privateKey});
  const count=async id=>Number((await one("select count(*) from payshap_test.inbox where event_id=$1",[id])).count);
  const send=({headers,raw},status=200,opts={})=>new Promise((resolve,reject)=>{
    const req=http.request(receiver.url+(opts.suffix||""),{method:opts.method||"POST",headers,
      agent:false,timeout:8000},res=>{
      let text="";
      res.setEncoding("utf8").on("data",s=>text+=s).on("end",()=>{
        try {
          if(Array.isArray(status)) {
            assert(status.includes(res.statusCode));
            return resolve(res.statusCode);
          }
          assert.equal(res.statusCode,status,"HTTP "+res.statusCode+" expected "+status+" "+text);
          const parsed=JSON.parse(text);
          if(status===200) {
            assert.deepEqual(Object.keys(parsed).sort(),["receiptId","receivedAt"]);
            assert.match(parsed.receiptId,/^[a-f0-9-]{36}$/);
            assert(Number.isFinite(Date.parse(parsed.receivedAt)));
          } else assert.deepEqual(parsed,{error:status===503?"temporarily_unavailable":"rejected"});
          resolve(parsed);
        } catch(e){reject(e)}
      });
    });
    req.on("error",reject);
    if(opts.chunked) req.write(raw);
    if(opts.stall) req.write("{");
    else req.end(opts.chunked?undefined:raw);
  });
  try {
    const e=event(), signed=envelope(e);
    await send(signed,405,{method:"PUT"});
    await send(signed,404,{suffix:"?enable=true"});
    await send({...signed,headers:{...signed.headers,"content-type":"text/plain"}},415);
    await send(envelope("x".repeat(8193)),413);
    await send(envelope("x".repeat(8193)),413,{chunked:true});
    await send(signed,408,{stall:true});
    await send(envelope("{"),400);
    await send(envelope(signed.raw.replace('{"schemaVersion":1','{"schemaVersion":1,"schemaVersion":1')),400);
    await send(envelope(signed.raw.replace("24950","24950.0")),400);
    await send({...signed,headers:{"content-type":"application/json"}},401);
    await send({...signed,raw:signed.raw+" "},401);
    await send({...signed,headers:{...signed.headers,"x-ps-nonce":uuid()}},401);
    await send({...signed,headers:{...signed.headers,"x-ps-key":["one","one"]}},401);
    for (const options of [{issuer:"unknown"},{kid:"unknown"},{key:outside.privateKey},
      {kid:"outside",key:outside.privateKey},{time:seconds()-200},{time:seconds()+200},
      {method:"GET"},{path:"/another"},{audience:"production"},{nonce:"bad"}])
      await send(envelope(e,options),401);
    for (const change of [{schemaVersion:2},{eventId:"bad"},{transactionId:null},
      {provider:"fixture-b"},{provider:"unknown"},{environment:"live"},{direction:"outgoing"},
      {type:"withdrawal"},{status:"paid"},{amountCents:-1},{amountCents:0},{amountCents:0.5},
      {amountCents:"24950"},{amountCents:2**60},{amountCents:1000000000000},
      {currency:"USD"},{reference:null},{reference:"A".repeat(33)},{occurredAt:"2026-02-30T00:00:00.000Z"},
      {providerAt:"yesterday"},{providerAt:undefined},{extra:true},{destinationId:uuid()},
      {destinationVersion:2},{destinationVersion:1.5}]) await send(envelope(event(change)),422);
    assert.equal((await one("select count(*) from payshap_test.inbox")).count,"0");
    assert.equal((await one("select count(*) from payshap_test.deliveries")).count,"0");
    console.log("PASS transport limits, timeout, strict validation, signature context and environment gates");

    // A delivery can age while waiting for a database connection or a lock.
    const late=await pool.query("select payshap_test.receive($1,$2,$3,$4,$5) result",
      ["fixture","one",uuid(),seconds()-121,Buffer.from(signed.raw)]);
    assert.equal(late.rows[0].result.error,"stale");
    assert.equal(await count(e.eventId),0);
    const original=await send(signed);
    await send(signed,409);
    await send(envelope(event(),{nonce:signed.headers["x-ps-nonce"]}),409);
    assert.deepEqual(await send(envelope(e)),original);
    keys.set("two",entry(rotated));
    assert.deepEqual(await send(packet(e)),original);
    keys.get("one").active=false;
    await send(envelope(e),401);
    await send(packet({...e,amountCents:1}),409);
    const stored=await one("select * from payshap_test.inbox where receipt_id=$1",[original.receiptId]);
    assert.equal(stored.evidence.toString(),signed.raw);
    assert.deepEqual(stored.digest,createHash("sha256").update(signed.raw).digest());
    assert.equal(stored.amount_cents,"24950");
    assert.equal(stored.processing,"received");
    assert.equal(await count(e.eventId),1);
    assert.deepEqual((await query("select reason from payshap_test.security_log order by reason")).rows.map(r=>r.reason),
      ["conflict","replay","replay"]);
    console.log("PASS durable original receipt, rotation, revocation, replay, evidence digest and conflict audit");
    const shared={transactionId:uuid()};
    for(const [type,direction,status] of [
      ["request","outgoing","created"],["request","outgoing","approved"],["credit","incoming","notified"],
      ["credit","incoming","pending"],["credit","incoming","failed"],["credit","incoming","confirmed"],
      ["reversal","outgoing","reversed"],["correction","incoming","corrected"]])
      await send(packet(event({...shared,type,direction,status})));
    assert.equal((await one("select count(*) from payshap_test.inbox where transaction_id=$1",[shared.transactionId])).count,"8");
    const noRef=await send(packet(event({reference:undefined})));
    assert.equal((await one("select reference from payshap_test.inbox where receipt_id=$1",[noRef.receiptId])).reference,null);
    await send(packet(event({reference:"UNMATCHED"})));
    assert.deepEqual(await read(pending),pending);
    console.log("PASS distinct lifecycle events, absent and unmatched references, expected attempt unchanged");

    const repeated=event(),samePacket=packet(repeated);
    const responses=await Promise.all([send(samePacket,[200,409]),send(samePacket,[200,409])]);
    assert.deepEqual(responses.sort(),[200,409]);
    assert.equal(await count(repeated.eventId),1);
    const concurrent=event();
    const copies=await Promise.all(Array.from({length:24},()=>send(packet(concurrent))));
    assert.equal(new Set(copies.map(x=>JSON.stringify(x))).size,1);
    assert.equal(await count(concurrent.eventId),1);
    const batch=await Promise.all(Array.from({length:64},()=>send(packet(event()))));
    assert.equal(new Set(batch.map(x=>x.receiptId)).size,64);
    assert.equal((await one("select count(*) from payshap_test.inbox where receipt_id=any($1::uuid[])",[batch.map(x=>x.receiptId)])).count,"64");
    console.log("PASS 24 parallel deliveries = one receipt and one event, 64 parallel independent inserts");

    await checkAccess(db,pool,original);
    for(const phase of ["during","commit"]) {
      const failed=event(),request=packet(failed);
      await query(`create function payshap_test.inject_failure() returns trigger language plpgsql as $$
        begin raise exception 'synthetic failure'; end $$;
        create ${phase==="commit"?"constraint":""} trigger ps_fault after insert on payshap_test.deliveries
        ${phase==="commit"?"deferrable initially deferred":""}
        for each row execute function payshap_test.inject_failure()`);
      await send(request,503);
      assert.equal(await count(failed.eventId),0);
      assert.equal((await one("select count(*) from payshap_test.deliveries where nonce=$1",[request.headers["x-ps-nonce"]])).count,"0");
      await query("drop trigger ps_fault on payshap_test.deliveries; drop function payshap_test.inject_failure()");
      await send(request);
      assert.equal(await count(failed.eventId),1);
    }
    console.log("PASS database statement and deferred commit failures, complete rollback, authorized retry");

    // Hold persistence so the client can drop the connection after the body
    // reaches PostgreSQL. Then allow the transaction to commit without a reader.
    const lost=event(),wire=packet(lost),blocker=await db.connect();
    try {
      await blocker.query("begin; lock table payshap_test.deliveries in access exclusive mode");
      const request=http.request(receiver.url,{method:"POST",headers:wire.headers,agent:false});
      request.on("error",()=>{});
      request.end(wire.raw);
      await until(async()=> (await one("select exists(select from pg_stat_activity where application_name='synthetic-ingestion' and wait_event_type='Lock') as waiting")).waiting);
      assert.equal(request.res,null);
      request.destroy();
      await blocker.query("commit");
    } finally {await blocker.query("rollback");blocker.release()}
    await until(async()=>await count(lost.eventId)===1);
    const persisted=await one("select receipt_id from payshap_test.inbox where event_id=$1",[lost.eventId]);
    await receiver.close();
    receiver=await startReceiver(config);
    const recovered=await send(packet(lost));
    assert.equal(recovered.receiptId,persisted.receipt_id);
    assert.equal(await count(lost.eventId),1);
    await send(wire,409);
    assert.deepEqual(await send(packet(e)),original);
    assert.deepEqual(await read(pending),pending);
    assert.equal((await one("select count(*) from payshap_test.history")).count,"1");
    assert.equal((await one("select payment_status from public.storefront_orders")).payment_status,"unpaid");
    for(const table of ["publisher_commissions","platform_fee_obligations"])
      assert.equal((await one("select count(*) from private."+table)).count,"0");
    console.log("PASS lost acknowledgement, receiver restart, retry, no order, attempt or financial changes");
    await rotate(2);
    await send(packet(event()),422);
    assert.deepEqual(await send(packet(e)),original);
    console.log("PASS prior receipts survive destination rotation, retired destination rejects new evidence");
  } finally {await receiver.close()}
}

async function until(fn) {
  for(let i=0;i<80;i++){if(await fn())return;await wait(20)}
  assert.fail("expected database condition");
}
async function checkAccess(db,pool,original) {
  const q=(text,args)=>db.query(text,args);
  const tables=["inbox","deliveries","security_log"];
  assert.equal((await q(`select count(*) from pg_class where relnamespace='payshap_test'::regnamespace
    and relname=any($1) and relrowsecurity`,[tables])).rows[0].count,"3");
  for(const t of tables) {
    await assert.rejects(q("delete from payshap_test."+t),/append only/);
    await assert.rejects(q("truncate payshap_test."+t+" cascade"),/append only/);
    await assert.rejects(pool.query("select * from payshap_test."+t),{code:"42501"});
  }
  await assert.rejects(q("update payshap_test.inbox set amount_cents=1"),/append only/);
  const cols=(await q(`select attname from pg_attribute where attrelid='payshap_test.inbox'::regclass
    and attnum>0 and attname not in ('receipt_id','digest')`)).rows.map(r=>r.attname).join(",");
  await assert.rejects(q(`insert into payshap_test.inbox(${cols}) select ${cols} from payshap_test.inbox
    where receipt_id=$1`,[original.receiptId]),{code:"23505"});
  await assert.rejects(q("insert into payshap_test.deliveries select * from payshap_test.deliveries limit 1"),{code:"23505"});
  for(const role of ["anon","authenticated","service_role","ps_backend","ps_operator","ps_ingest_fixture","ps_recorder"]) {
    const sql=["update public.storefront_orders set payment_status='paid'",
      "update payshap_test.attempts set status='matched'",
      "insert into private.publisher_commissions default values",
      "insert into private.platform_fee_obligations default values"];
    if(role!=="ps_recorder") sql.push("select * from payshap_test.inbox","insert into payshap_test.inbox default values");
    if(!["ps_recorder","ps_ingest_fixture"].includes(role))
      sql.push("select payshap_test.receive('x','y',gen_random_uuid(),1,'{}'::bytea)");
    for(const statement of sql) {
      const c=await db.connect();
      try {
        await c.query("begin;set local role "+role);
        await assert.rejects(c.query(statement),{code:"42501"});
      } finally {await c.query("rollback");c.release()}
    }
  }
  assert.equal((await q("select count(*) from pg_proc where pronamespace='payshap_test'::regnamespace and proconfig is null")).rows[0].count,"0");
  console.log("PASS immutable evidence, database uniqueness, RLS, role denials and restricted definer");
}
cluster(main,{receiver:true}).catch(e=>{console.error(e);process.exitCode=1});
