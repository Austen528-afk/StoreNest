"use strict";
const assert=require("node:assert/strict");
const {spawn,execFile,execFileSync}=require("node:child_process");
const {once}=require("node:events");
const {promisify}=require("node:util");
const {randomBytes,createHmac}=require("node:crypto");
const {mkdtemp,rm}=require("node:fs/promises");
const {tmpdir}=require("node:os");
const {join}=require("node:path");
const net=require("node:net");
const exec=promisify(execFile);
const sql=q=>execFileSync("psql",["-XAtq","-v","ON_ERROR_STOP=1","-c",q],{encoding:"utf8"}).trim();
const snapshot=()=>sql("select jsonb_build_array((select jsonb_agg(o order by id) from public.storefront_orders o),(select jsonb_agg(p order by id) from storenest_private.expected_eft_payments p),(select jsonb_agg(l order by order_id) from storenest_private.eft_payment_orders l))");
const env={...process.env,NODE_ENV:"development",EFT_DEV_SIMULATOR:"enabled",EFT_DEV_RECEIVER:"enabled",
  EFT_DEV_PROVIDER:"sim-test",EFT_DEV_ACCOUNT:"fixture-account",EFT_DEV_SIGNING_KEY:randomBytes(32).toString("hex")};
const encode=o=>Buffer.from(JSON.stringify(o)).toString("base64url");
const claims=encode({alg:"HS256",typ:"JWT"})+"."+encode({role:"eft_dev_ingestor",exp:Math.floor(Date.now()/1000)+300});
const jwt=claims+"."+createHmac("sha256",process.env.PGRST_JWT_SECRET).update(claims).digest("base64url");
async function start(token){
  const child=spawn(process.execPath,["server/eft/local.cjs"],{env:{...env,EFT_DEV_INGEST_TOKEN:token},stdio:"ignore"});
  for(let i=0;i<80;i++){
    if(child.exitCode!==null)throw new Error("Local receiver exited.");
    const ready=await new Promise(resolve=>{
      const socket=net.connect(54332,"127.0.0.1");
      socket.once("connect",()=>{socket.destroy();resolve(true);});
      socket.once("error",()=>resolve(false));
    });
    if(ready)return child;
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  child.kill(); throw new Error("Receiver startup timeout.");
}
async function stop(child){if(child && child.exitCode===null && !child.signalCode){const done=once(child,"exit");child.kill();await done;}}
async function run(){
  assert.equal(process.env.PGHOST,"127.0.0.1");
  const dir=await mkdtemp(join(tmpdir(),"eft-simulator-"));
  const cli=async(...args)=>(await exec(process.execPath,["tools/eft/simulator.cjs",...args],{env:{...env,PGUSER:"sim_audit_reader"}})).stdout;
  const ref=sql("select reference from storenest_private.expected_eft_payments where amount_cents=3500 limit 1");
  const second=sql("set request.jwt.claim.sub='00000000-0000-4000-8000-000000000002'; select test_checkout(jsonb_build_array(test_group('aaaaaaaa-0000-4000-8000-000000000001')))->>'reference'");
  assert.notEqual(ref,second);
  sql("create role sim_audit_reader login; grant usage on schema storenest_private to sim_audit_reader; grant select on storenest_private.development_eft_events to sim_audit_reader; create policy sim_test_read on storenest_private.development_eft_events for select to sim_audit_reader using (true)");
  const before=snapshot();
  let server;
  try{
    const retry=join(dir,"retry");
    await cli("prepare",retry,"correct",ref,"3500");
    server=await start("invalid-fixture-token");
    await assert.rejects(cli("send",retry),e=>e.stderr.includes("HTTP 503"));
    await stop(server);server=await start(jwt);
    assert.match(await cli("send",retry),/HTTP 201/);
    assert.match(await cli("send",retry),/HTTP 200/);
    for(const scenario of ["wrong-reference","wrong-amount","duplicate","same-amount","concurrent","pending","settled","reversed","lifecycle","invalid-signature","delayed"]){
      const file=join(dir,scenario);
      await cli("prepare",file,scenario,ref,"3500",...(scenario==="same-amount"?[second]:[]));
      const result=await cli("send",file);
      if(scenario==="invalid-signature")assert.match(result,/HTTP 401/);
      else assert.match(result,/audit verified/);
      if(scenario==="duplicate")assert.match(result,/HTTP 200/);
    }
    const rows=JSON.parse(sql("select jsonb_agg(to_jsonb(e)) from storenest_private.development_eft_events e where provider='sim-test'"));
    const events=rows.map(row=>JSON.parse(row.authenticated_body));
    const group=scenario=>events.filter(e=>e.metadata.scenario===scenario);
    assert.equal(rows.length,17);
    assert.ok(rows.every(r=>r.processing_state==="received" && r.evidence_type==="development"));
    assert.ok(events.every(e=>e.metadata.synthetic===true));
    assert.notEqual(group("wrong-reference")[0].reference,ref);
    assert.equal(group("wrong-amount")[0].amount_cents,3501);
    assert.equal(group("duplicate").length,1);
    assert.equal(group("invalid-signature").length,0);
    assert.deepEqual(group("same-amount").map(e=>e.reference).sort(),[ref,second].sort());
    assert.ok(group("same-amount").every(e=>e.amount_cents===3500));
    assert.equal(new Set(group("concurrent").map(e=>e.transaction_id)).size,4);
    assert.deepEqual(group("lifecycle").map(e=>e.status).sort(),["pending","reversed","settled"]);
    assert.equal(new Set(group("lifecycle").map(e=>e.transaction_id)).size,1);
    assert.ok(Date.now()-Date.parse(group("delayed")[0].event_time)>=3600000);
    assert.equal(snapshot(),before);
    console.log("PASS simulator CLI -> local receiver -> PostgREST -> PostgreSQL; 17 synthetic rows, retry after HTTP 503, all scenarios, financial records unchanged");
  }finally{await stop(server);await rm(dir,{recursive:true,force:true});}
}
run().catch(e=>{console.error(e.message);process.exitCode=1;});
