"use strict";
const {test,before,after} = require("node:test");
const assert = require("node:assert/strict");
const crypto=require("node:crypto");
const http=require("node:http");
const P=require("../../server/bank-bridge/protocol.cjs");
const {localServer}=require("../../server/bank-bridge/local.cjs");
const {openPool,one,issue}=require("../../server/bank-bridge/storage.cjs");
const {Pool}=require("../../server/bank-bridge/node_modules/pg");
const admin=openPool("admin");
const root=new Pool({host:"127.0.0.1",port:55432,database:"bridge_step4_dev",user:"postgres",
  password:process.env.BRIDGE_TEST_PG_PASSWORD});
let server,base,dest,other,a,b,baseline;
async function start(options) {
  const s=localServer(options);
  await new Promise(resolve=>s.listen(0,"127.0.0.1",resolve));
  return s;
}
async function close(s){await new Promise(resolve=>s.close(resolve));}
const url=s=>"http://127.0.0.1:"+s.address().port;
function keys() {
  const {publicKey,privateKey}=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const der=publicKey.export({type:"spki",format:"der"});
  return {privateKey,key:P.sha(der),spki:der.toString("base64")};
}
const sign=(key,msg)=>crypto.sign("sha256",Buffer.from(msg),key).toString("base64");
async function post(path,body,headers={},endpoint=base) {
  const r=await fetch(endpoint+path,{method:"POST",headers:{"content-type":"application/json",...headers},body});
  return {code:r.status,...await r.json()};
}
function redeem(ch,k,over={}) {
  const e={...ch,spki:k.spki,...over};
  e.proof=sign(k.privateKey,P.enrollmentMessage(e.device,e.destination,e.key,e.token));
  return post(P.ENROLL,JSON.stringify(e));
}
async function enroll(destination=dest,rotate=null) {
  const k=keys(), ch=await issue(admin,destination,k.key,rotate);
  assert.equal((await redeem(ch,k)).code,201);
  return {...k,device:ch.device};
}
function body(id=crypto.randomUUID()) {
  const time=new Date().toISOString();
  return JSON.stringify({version:1,parser_version:1,evidence_id:id,source:"android_notification",bank:"capitec",
    direction:"credit",currency:"ZAR",amount_cents:3500,reference:"SN0123456789ABCD",posted_at:time,captured_at:time});
}
function headers(k,raw,delta=0) {
  const ts=String(Math.floor(Date.now()/1000)+delta), nonce=crypto.randomBytes(16).toString("hex");
  return {"x-bridge-device":k.device,"x-bridge-key":k.key,"x-bridge-algorithm":"ES256-DER",
    "x-bridge-timestamp":ts,"x-bridge-nonce":nonce,
    "x-bridge-signature":sign(k.privateKey,P.requestMessage(k.device,k.key,ts,nonce,P.sha(raw)))};
}
const send=(k,raw,h=headers(k,raw))=>post(P.PATH,raw,h);
async function count(t){return Number((await root.query("select count(*) n from bridge."+t)).rows[0].n);}
async function snapshot() {
  const {rows}=await root.query("select schemaname,tablename from pg_tables where schemaname in ('public','private','storenest_private') order by 1,2");
  const result={};
  for(const {schemaname,tablename} of rows) {
    const name=[schemaname,tablename].map(x=>'"'+x.replaceAll('"','""')+'"').join(".");
    result[name]=(await root.query("select md5(coalesce(string_agg(j,'' order by j),'')) h from (select to_jsonb(t)::text j from "+name+" t) s")).rows[0].h;
  }
  return result;
}
before(async()=>{
  server=await start();base=url(server);
  baseline=await snapshot();
  if(process.env.BRIDGE_CHECK_EFT==="yes") for(const t of ['"public"."storefront_orders"',
    '"storenest_private"."development_eft_events"','"storenest_private"."eft_dev_payment_claims"'])
    assert.ok(Object.hasOwn(baseline,t),t);
  dest=await require("./approved-destination.cjs")(admin);
  other=await require("./approved-destination.cjs")(admin);
  a=await enroll();b=await enroll(other);
});
after(async()=>{try {assert.deepEqual(await snapshot(),baseline);}finally{if(server)await close(server);await admin.end();await root.end();}});

test("single-use enrollment binds operator fingerprint, destination, device and P-256 possession",async()=>{
  const k=keys(), c=await issue(admin,dest,k.key);
  assert.equal((await redeem(c,k,{destination:other})).code,401);
  assert.equal((await redeem(c,k,{device:a.device})).code,401);
  assert.equal((await redeem(c,keys())).code,401);
  assert.equal((await redeem(c,{...k,privateKey:keys().privateKey})).code,401);
  assert.equal((await redeem(c,k)).code,201);
  assert.equal((await redeem(c,k)).code,401);
  const k2=keys(),expired=await issue(admin,dest,k2.key);
  await root.query("update bridge.challenges set expires_at=now()-interval '1 minute' where token_hash=$1",[P.sha(expired.token)]);
  assert.equal((await redeem(expired,k2)).code,401);
  await assert.rejects(issue(admin,other,k2.key,a.device));
  await assert.rejects(issue(admin,other,a.key));
  const wrong=crypto.generateKeyPairSync("ec",{namedCurve:"secp384r1"}).publicKey.export({type:"spki",format:"der"});
  assert.throws(()=>P.publicKey(wrong));
});

test("authentication covers exact body, key, device, freshness, algorithm and unambiguous headers",async()=>{
  const raw=body(),h=headers(a,raw);
  for(const altered of [raw+" ",raw.replace("3500","3600")]) assert.equal((await send(a,altered,h)).code,401);
  for(const override of [{"x-bridge-device":b.device},{"x-bridge-key":b.key},{"x-bridge-signature":"AAAA"},
    {"x-bridge-device":crypto.randomUUID()},{"x-bridge-algorithm":"HS256"},{"x-bridge-nonce":"00"}])
    assert.equal((await send(a,raw,{...h,...override})).code,401);
  for(const dt of [-301,301]) assert.equal((await send(a,raw,headers(a,raw,dt))).code,401);
  assert.equal((await post(P.PATH,raw)).code,401);
  const duplicate=await new Promise((resolve,reject)=>{
    const req=http.request(base+P.PATH,{method:"POST",headers:{...h,"content-type":"application/json","x-bridge-device":[a.device,a.device]}},r=>{
      r.resume();resolve(r.statusCode);
    });req.on("error",reject);req.end(raw);
  });
  assert.equal(duplicate,400);
});

test("only sanitized flat v1 integers and UTC observations pass the byte-level parser",async()=>{
  const raw=body();
  for(const bad of [raw.replace('"version":1','"version":2'),raw.replace('"version":1','"version":1,"v\\u0065rsion":1'),
    raw.replace("3500","3500.0"),raw.replace("3500","3.5e3"),raw.replace("3500","9007199254740992"),
    raw.replace("3500","0"),raw.replace("3500",'"3500"'),raw.replace("ZAR","USD"),
    raw.replace("android_notification","bank_event"),raw.replace("SN0123456789ABCD","sensitive free text"),
    raw.replace("SN0123456789ABCD","' OR 'a'='a"),raw.replace("{",'{"raw_notification":"private",'),
    raw.replace("3500",'{"x":1,"x":2}'),raw.replace(/"posted_at":"[^"]+"/,'"posted_at":"2026-02-30T12:00:00Z"'),
    raw.replace(/"captured_at":"[^"]+"/,'"captured_at":"2099-01-01T00:00:00Z"'),raw+"{}"])
    assert.equal((await send(a,bad)).code,400);
  assert.equal((await send(a,raw+" ".repeat(4096))).code,413);
  const invalid=Buffer.concat([Buffer.from(raw),Buffer.from([0xff])]);
  assert.equal((await send(a,invalid)).code,400);
});

test("atomic concurrent commit, lost ACK retry, nonce replay, conflict and distinct equal amounts",async()=>{
  const raw=body(), initial=await count("queue"), h=headers(a,raw);
  const pair=await Promise.all([send(a,raw,h),send(a,raw,h)]);
  assert.deepEqual(pair.map(x=>x.code).sort(),[202,401]);
  const first=pair.find(x=>x.code===202);
  const receipt=first.receipt;
  assert.equal(first.evidence_id,JSON.parse(raw).evidence_id);assert.equal(first.body_sha256,P.sha(raw));
  const retries=await Promise.all(Array.from({length:10},()=>send(a,raw)));
  assert.ok(retries.every(r=>r.code===200 && r.receipt===receipt && r.evidence_id===first.evidence_id && r.body_sha256===first.body_sha256));
  const conflict=raw.replace("3500","3501");
  for(let i=0;i<2;i++)assert.equal((await send(a,conflict)).code,409);
  assert.equal((await root.query("select * from bridge.conflicts where receipt=$1",[receipt])).rowCount,1);
  assert.equal(await count("queue"),initial+1);
  const requests=await Promise.all(Array.from({length:8},()=>send(a,body())));
  assert.ok(requests.every(r=>r.code===202));
  assert.equal((await send(b,raw)).code,202);
  assert.equal(await count("queue"),initial+10);
  const stored=(await root.query("select * from bridge.evidence where receipt=$1",[receipt])).rows[0];
  assert.equal(stored.digest,P.sha(raw));assert.equal(stored.destination,dest);
  assert.equal(stored.provenance,"synthetic_unverified");
});

test("connection lost after commit returns the durable receipt on a fresh retry",async()=>{
  const receive=require("../../server/bank-bridge/receiver.cjs").createReceiver();
  let committed;
  const dropped=http.createServer((req,res)=>{
    res.end=data=>{ committed=JSON.parse(data).receipt; res.destroy(); };
    receive(req,res);
  });
  await new Promise(r=>dropped.listen(0,"127.0.0.1",r));
  const raw=body(),initial=await count("queue");
  try {
    await assert.rejects(post(P.PATH,raw,headers(a,raw),url(dropped)));
    assert.ok(committed);
    const retry=await send(a,raw);
    assert.equal(retry.code,200);assert.equal(retry.receipt,committed);
    assert.equal(await count("queue"),initial+1);
  }finally {await close(dropped);await receive.close();}
});

test("pre-commit failure rolls back evidence, queue, nonce and audit; identical signed retry succeeds",async()=>{
  const raw=body(),h=headers(a,raw), before=await Promise.all(["evidence","nonces","queue","audit"].map(count));
  await root.query("create function bridge.test_fault() returns trigger language plpgsql as $$begin raise exception 'synthetic fault'; end$$; create trigger fault before insert on bridge.queue for each row execute function bridge.test_fault()");
  try {assert.equal((await send(a,raw,h)).code,503);} finally {
    await root.query("drop trigger fault on bridge.queue;drop function bridge.test_fault()");
  }
  assert.deepEqual(await Promise.all(["evidence","nonces","queue","audit"].map(count)),before);
  assert.equal((await send(a,raw,h)).code,202);
});

test("rotation retires old key, stale challenges fail, revocation stops future receipts and enrollment",async()=>{
  const k=await enroll(),old=keys(),stale=await issue(admin,dest,old.key,k.device);
  const next=await enroll(dest,k.device),raw=body();
  assert.equal((await redeem(stale,old)).code,401);
  assert.equal((await send(k,raw)).code,401);
  assert.equal((await send(next,raw)).code,202);
  const waiting=keys(),pending=await issue(admin,dest,waiting.key,k.device);
  assert.equal(await one(admin,"select bridge.revoke_device($1) result",[k.device]),true);
  assert.equal((await send(next,body())).code,401);
  assert.equal((await redeem(pending,waiting)).code,401);
  const audit=(await root.query("select event from bridge.audit where device=$1 order by id",[k.device])).rows.map(r=>r.event);
  assert.ok(["enrolled","rotated","revoked"].every(x=>audit.includes(x)));
});

test("rate limits, storage outage and hosted/production gates",async()=>{
  const k=await enroll(),raw=body();
  await root.query("insert into bridge.nonces(device,nonce) select $1,md5(i::text) from generate_series(1,120)i",[k.device]);
  assert.equal((await send(k,raw)).code,429);
  for(const env of [{...process.env,VERCEL:"1"},{...process.env,NODE_ENV:"production"},{...process.env,BRIDGE_DEV_RECEIVER:"off"}]){
    const s=await start({env});try {assert.equal((await post(P.PATH,raw,headers(a,raw),url(s))).code,404);}finally{await close(s);}
  }
  const disabled=await start({env:{...process.env,BRIDGE_DEV_ENROLLMENT:"off"}});
  try {assert.equal((await post(P.ENROLL,"{}",{},url(disabled))).code,404);}finally{await close(disabled);}
  const down=await start({connect(){throw Error("disconnected");}});
  try {assert.equal((await post(P.PATH,raw,headers(a,raw),url(down))).code,503);}finally{await close(down);}
  const clock=Date.now(); const limited=await start({now:()=>clock});
  try {
    for(let i=0;i<240;i++)assert.equal((await post(P.PATH,"{}",{},url(limited))).code,401);
    assert.equal((await post(P.PATH,"{}",{},url(limited))).code,429);
  }finally{await close(limited);}
});

test("RLS and least privilege across all Bridge tables and entrypoints",async()=>{
  const roles=["bridge_rx_local","bridge_admin_local","bridge_enroll_local","bridge_match_local","bridge_review_local"];
  if(process.env.BRIDGE_CHECK_EFT==="yes") roles.push("anon","authenticated","service_role","eft_dev_ingestor");
  for(const role of roles){
    const {rows}=await root.query("select c.relrowsecurity rls,has_table_privilege($1,c.oid,'select,insert,update,delete,truncate') direct from pg_class c where c.relnamespace='bridge'::regnamespace and relkind='r'",[role]);
    assert.ok(rows.length>=9 && rows.every(r=>r.rls && !r.direct));
    const {rows:fns}=await root.query("select proname from pg_proc where pronamespace='bridge'::regnamespace and has_function_privilege($1,oid,'execute') order by proname",[role]);
    const allow={bridge_review_local:["request_redrive","review_health"],bridge_match_local:["claim_candidates","decide_candidate","defer_candidate"],bridge_rx_local:["accept","key_for"],bridge_admin_local:["approve_verified","issue","revoke_device"],bridge_enroll_local:["redeem"]};
    assert.deepEqual(fns.map(f=>f.proname),allow[role] || []);
  }
});

test("independent destination approval uses versioned field boundaries and fails closed on drift",async()=>{
  const {identity}=require("../../server/bank-bridge/destination.cjs");
  const fields={bank_name:"TEST",account_holder:"TEST",account_number:"TEST ONLY",branch_code:"TEST"};
  const digest=identity(fields);
  const encoded=await one(root,"select bridge.identity_v1($1,$2,$3,$4) result",Object.values(fields));
  assert.ok(digest.equals(encoded));
  assert.ok(digest.equals(identity(Object.fromEntries(Object.entries(fields).reverse()))));
  for(const changed of [{bank_name:"TES",account_holder:"TTEST"},{account_number:"TEST ONLY "},{branch_code:"OTHER"}]){
    await assert.rejects(admin.query("select bridge.approve_verified($1)",[identity({...fields,...changed})]));
  }
  const unbound=await one(root,"select bridge.approve_destination() result");
  await assert.rejects(issue(admin,unbound,keys().key));
  const client=await root.connect();
  try {
    await client.query("begin");
    await client.query("update storenest_private.eft_receiving_destination set branch_code='OTHER'");
    assert.equal(await one(client,"select bridge.current_binding($1) result",[dest]),false);
  } finally {await client.query("rollback");client.release();}
});

test("latest concurrent rotation wins and queued ingestion rechecks revocation at commit",async()=>{
  const device=await enroll(), left=keys(),right=keys();
  const challenges=await Promise.all([issue(admin,dest,left.key,device.device),issue(admin,dest,right.key,device.device)]);
  const codes=await Promise.all([redeem(challenges[0],left),redeem(challenges[1],right)]);
  assert.deepEqual(codes.map(r=>r.code).sort(),[201,401]);
  const active={...(codes[0].code===201?left:right),device:device.device};
  const raw=body(),h=headers(active,raw);
  const checked=Promise.withResolvers(), resume=Promise.withResolvers();
  const paused=await start({connect(kind){
    const db=openPool(kind);
    return {end:()=>db.end(),async query(sql,args){
      if(sql.startsWith("select bridge.accept(")) {
        checked.resolve();await resume.promise;
      }
      return db.query(sql,args);
    }};
  }});
  try {
    const upload=post(P.PATH,raw,h,url(paused));
    await Promise.race([checked.promise,upload.then(()=>{throw Error("Expected commit-stage barrier");})]);
    await admin.query("select bridge.revoke_device($1)",[device.device]);
    resume.resolve();
    assert.equal((await upload).code,401);
    assert.equal((await send(active,raw)).code,401);
    assert.equal(await one(root,"select count(*)::int result from bridge.evidence where device=$1",[device.device]),0);
  } finally {resume.resolve();await close(paused);}
});

test("restricted roles cannot create objects, use Bridge sequences, write financial rows or claim EFT",async()=>{
  for(const role of ["bridge_admin_local","bridge_rx_local","bridge_enroll_local","bridge_match_local","bridge_review_local"]){
    const client=await root.connect();
    try {
      await client.query("set role "+role);
      for(const sql of ["update public.storefront_orders set payment_status=payment_status where false",
        "select public.ingest_dev_eft_event('{}',0,'')","select storenest_private.match_development_credit('','')",
        "create table bridge.disallowed(n int)","select nextval('bridge.audit_id_seq')"])
        await assert.rejects(client.query(sql),{code:"42501"});
    } finally {await client.query("reset role");client.release();}
  }
});

test("review commands preserve leases, require an active device and record the actor",async()=>{
  const reviewer=openPool("review"),k=await enroll(),raw=body();
  try {
    const {receipt}=await send(k,raw);
    const lease=crypto.randomUUID();
    await root.query("update bridge.queue set lease=$2,due=now()+interval '1 minute' where receipt=$1",[receipt,lease]);
    for(let i=0;i<2;i++) assert.equal(await one(reviewer,"select bridge.request_redrive($1) result",[receipt]),"scheduled");
    assert.equal(await one(root,"select lease result from bridge.queue where receipt=$1",[receipt]),lease);
    await admin.query("select bridge.revoke_device($1)",[k.device]);
    assert.equal(await one(reviewer,"select bridge.request_redrive($1) result",[receipt]),"revoked");
    assert.equal(await one(reviewer,"select bridge.request_redrive($1) result",[crypto.randomUUID()]),"unknown");
    assert.ok((await reviewer.query("select * from bridge.review_health()")).rowCount===1);
    assert.equal(await one(root,"select count(*)::int result from bridge.audit where actor='bridge_review_local' and event='operator_redrive' and detail like $1",[receipt+"%"]),3);
  } finally {await reviewer.end();}
});

test("operator hands off the challenge once in a private file",async()=>{
  const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
  const run=require("node:util").promisify(require("node:child_process").execFile);
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bridge-handoff-"));
  const file=path.join(dir,"challenge.json"), k=keys();
  const args=["server/bank-bridge/operator.cjs","issue",dest,k.key,file];
  try {
    const result=await run(process.execPath,args,{env:process.env});
    assert.equal(result.stdout.trim(),'"Private challenge handoff written"');
    assert.equal(result.stderr,"");
    const c=JSON.parse(await fs.readFile(file,"utf8"));
    assert.equal((await fs.stat(file)).mode & 0o777,0o600);
    await assert.rejects(run(process.execPath,args));
    assert.equal((await redeem(c,k)).code,201);
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});
