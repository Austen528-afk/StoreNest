"use strict";
const assert=require("node:assert/strict");
const {join}=require("node:path");
const {readFile,writeFile}=require("node:fs/promises");

// Uses the running Step 4 CLI and actual Step 3 HTTP/PostgREST services.
// Only setup, inspection and the one-shot retry fault use the fixture owner.
module.exports=async function matchingCases({dir,cli,sql,snapshot}){
  const view="storenest_private.development_eft_matching_history";
  const claims="storenest_private.eft_dev_payment_claims";
  const orders="storenest_private.eft_payment_orders";
  const payments="storenest_private.expected_eft_payments";
  const quote=value=>"'"+String(value).replaceAll("'","''")+"'";
  function checkout(customer,quantity,multi=false){
    const items="test_group('aaaaaaaa-0000-4000-8000-000000000001',"+quantity+")"+
      (multi?",test_group('bbbbbbbb-0000-4000-8000-000000000002')":"");
    return JSON.parse(sql("set request.jwt.claim.sub='00000000-0000-4000-8000-"+String(customer).padStart(12,"0")+
      "'; select test_checkout(jsonb_build_array("+items+"))"));
  }
  const multi=checkout(3,1,true), equal=checkout(4,1,true), competing=checkout(5,3);
  const expired=checkout(6,1);
  sql("update "+payments+" set created_at=now()-interval '25 hours', expires_at=now()-interval '1 hour' where reference="+quote(expired.reference));
  const replacement=checkout(6,1);
  assert.notEqual(expired.reference,replacement.reference);
  const recovery=checkout(7,1), lifecycle=checkout(8,1), outside=checkout(9,1);
  // Issue an authentic Step 2 record for a different verified fixture destination.
  sql("update storenest_private.eft_receiving_destination set account_number='SECOND'; "+
    "create or replace function public.get_storenest_eft_receiving_account() returns jsonb language sql as $$ "+
    "select to_jsonb(d)-'singleton' from storenest_private.eft_receiving_destination d $$");
  const otherAccount=checkout(10,1);
  sql("update storenest_private.eft_receiving_destination set account_number='TEST ONLY'");
  const baseline=snapshot();
  let checks=0;
  const result=(id)=>JSON.parse(sql("select to_jsonb(m) from "+view+" m where provider='sim-test' and event_id="+quote(id)));
  const expected=(id,state)=>{assert.equal(result(id).matching_outcome,state);checks++;};
  async function prepare(name,scenario,receipt){
    const file=join(dir,"match-"+name);
    await cli("prepare",file,scenario,receipt.reference,String(receipt.amount_cents));
    const data=JSON.parse(await readFile(file));
    return {file,data,id:data.run+"-e1-"+(["pending","reversed"].includes(scenario)?scenario:"settled")};
  }
  async function send(name,scenario,receipt){
    const plan=await prepare(name,scenario,receipt);
    await cli("send",plan.file);
    return plan;
  }
  const a=await send("multi","correct",multi), b=await send("equal","correct",equal);
  expected(a.id,"matched");expected(b.id,"matched");
  assert.deepEqual(result(a.id).order_ids.sort(),multi.order_ids.sort());
  assert.notEqual(result(a.id).candidate_payment_id,result(b.id).candidate_payment_id);
  assert.equal(result(a.id).order_ids.length,2);
  const replay=result(a.id);
  await cli("send",a.file);
  assert.deepEqual(result(a.id),replay);
  const wrong=await send("ref","wrong-reference",multi);
  expected(wrong.id,"unmatched_reference");
  const wrongAmount=await send("amount","wrong-amount",multi);
  expected(wrongAmount.id,"amount_mismatch");
  expected((await send("account","correct",otherAccount)).id,"account_mismatch");
  const pending=await send("pending","pending",multi);
  expected(pending.id,"not_settled");
  const reversed=await send("reverse","reversed",multi);
  expected(reversed.id,"reversed");
  const late=await prepare("late","correct",expired);
  late.data.time-=2*3600000;
  await writeFile(late.file,JSON.stringify(late.data));
  await cli("send",late.file);expected(late.id,"needs_review");
  assert.equal(result(late.id).reason,"outside_reference_window");
  assert.equal(result(late.id).reference,expired.reference);
  expected((await send("after-expiry","correct",expired)).id,"needs_review");
  expected((await send("before-created","delayed",outside)).id,"needs_review");

  const rivals=await Promise.all(["left","right"].map(name=>prepare(name,"correct",competing)));
  await Promise.all(rivals.map(r=>cli("send",r.file)));
  const decisions=rivals.map(r=>result(r.id).matching_outcome).sort();
  assert.deepEqual(decisions,["duplicate","matched"]);checks+=2;
  // Same provider transaction, second settlement pointing to a DIFFERENT payment.
  // The receiver keeps its Step 3 HTTP 409 contract and retains this contradiction.
  await writeFile(a.file,JSON.stringify({...a.data,ref:equal.reference}));
  await assert.rejects(cli("send",a.file),error=>error.stderr.includes("HTTP 409"));
  assert.equal(sql("select decision from storenest_private.development_eft_matching_conflicts where transaction_id="+quote(a.data.run+"-t1")),"duplicate");
  expected(a.id,"needs_review");expected(b.id,"matched");

  const settled=await send("then-reversed","settled",lifecycle);
  expected(settled.id,"matched");
  await writeFile(settled.file,JSON.stringify({...settled.data,scenario:"reversed"}));
  await cli("send",settled.file);
  expected(settled.id,"needs_review");expected(settled.data.run+"-e1-reversed","reversed");
  const contradictory=await send("first-settlement","settled",outside);
  expected(contradictory.id,"matched");
  await writeFile(contradictory.file,JSON.stringify({...contradictory.data,scenario:"pending",ref:equal.reference}));
  await cli("send",contradictory.file);
  expected(contradictory.data.run+"-e1-pending","duplicate");expected(contradictory.id,"needs_review");
  const lower=await prepare("case-sensitive","correct",multi);
  await writeFile(lower.file,JSON.stringify({...lower.data,ref:multi.reference.toLowerCase()}));
  await cli("send",lower.file);expected(lower.id,"unmatched_reference");
  const first=await send("reverse-first","reversed",replacement);
  await writeFile(first.file,JSON.stringify({...first.data,scenario:"settled"}));await cli("send",first.file);
  expected(first.data.run+"-e1-settled","needs_review");
  // Force a failure after claim insertion. Step 5 must roll the claim back and
  // recover both decision and claim together without another bank notification.
  sql("create sequence test_match_fault; create function test_match_fail_once() returns trigger language plpgsql as $$ "+
    "begin if nextval('public.test_match_fault')=1 then raise exception 'synthetic match failure' using errcode='40001'; end if; return new; end $$; "+
    "create trigger fail_test_match before insert on storenest_private.eft_dev_match_results for each row execute function test_match_fail_once()");
  const retry=await send("recover","correct",recovery);
  assert.equal(sql("select detection_state from storenest_private.development_eft_detections where event_id="+quote(retry.id)),"error");
  assert.equal(sql("select count(*) from "+claims+" where event_id="+quote(retry.id)),"0");
  for(let i=0;i<100 && sql("select count(*) from "+claims+" where event_id="+quote(retry.id))==="0";i++)
    await new Promise(resolve=>setTimeout(resolve,60));
  expected(retry.id,"matched");
  await cli("send",retry.file);
  assert.equal(sql("select attempts from storenest_private.development_eft_detections where event_id="+quote(retry.id)),"2");
  assert.equal(sql("select count(*) from "+orders+" where payment_id="+quote(result(retry.id).candidate_payment_id)),"1");
  assert.equal(snapshot(),baseline);
  console.log("PASS "+checks+"/"+checks+" expected reconciliation outcomes, two-store IDs, conflict quarantine, concurrent claims, expiry and recovery; financial snapshots identical");
};
