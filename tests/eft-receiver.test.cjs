"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {Readable}=require("node:stream");
const {createHmac,randomBytes}=require("node:crypto");
const {createReceiver}=require("../server/eft/receiver.cjs");
const env={NODE_ENV:"development",EFT_DEV_RECEIVER:"enabled",EFT_DEV_SIGNING_KEY:randomBytes(32).toString("hex"),
  EFT_DEV_PROVIDER:"local-test",EFT_DEV_ACCOUNT:"fixture-account",EFT_DEV_INGEST_TOKEN:"test-only"};
const event={event_id:"event-1",transaction_id:"credit-1",provider:env.EFT_DEV_PROVIDER,account_id:env.EFT_DEV_ACCOUNT,
  direction:"credit",reference:"SN123",amount_cents:1500,currency:"ZAR",event_time:"2026-12-10T10:00:00.000Z",
  status:"settled",metadata:{source_note:"synthetic fixture"}};
const time=1796896800;
async function request({body=JSON.stringify(event),timestamp=time,headers={},method="POST",chunks,clock=()=>time*1000,environment=env,outcome="stored"}={}) {
  const signature=createHmac("sha256",Buffer.from(env.EFT_DEV_SIGNING_KEY,"hex"))
    .update("eft-dev-v1\nlocal-test\n"+timestamp+"\n"+body).digest("hex");
  const req=Readable.from(chunks || [Buffer.from(body)]);
  req.method=method;
  req.headers={"content-type":"application/json","x-eft-source":"local-test","x-eft-timestamp":String(timestamp),"x-eft-signature":signature,...headers};
  const calls=[];
  const res={setHeader(){},status(code){this.code=code;return this;},json(value){this.result=value.result;}};
  await createReceiver({env:environment,now:clock,store:async(...args)=>{calls.push(args);return outcome;}})(req,res);
  return {code:res.code,result:res.result,calls};
}
test("authenticated original bytes, timestamp and signature reach storage",async()=>{
  const body=JSON.stringify(event,null,2);
  const result=await request({body});
  assert.equal(result.code,201);
  assert.deepEqual(result.calls[0].slice(0,2),[body,time]);
  assert.match(result.calls[0][2],/^[a-f0-9]{64}$/);
});
test("invalid credentials, unknown sources, stale and future signatures never reach storage",async()=>{
  for(const options of [{headers:{"x-eft-signature":undefined}},{headers:{"x-eft-signature":"0".repeat(64)}},
    {headers:{"x-eft-source":"customer"}},{timestamp:time-301},{timestamp:time+301}]){
    const r=await request(options); assert.equal(r.code,401); assert.equal(r.calls.length,0);
  }
});
test("reject invalid financial fields, malformed JSON, oversized messages and untrusted accounts",async()=>{
  for(const patch of [{amount_cents:0},{amount_cents:1.5},{amount_cents:Number.MAX_SAFE_INTEGER+1},{currency:"USD"},
    {reference:"\n123"},{reference:"A".repeat(36)},{account_id:"different"},{provider:"unknown"},
    {direction:"debit"},{status:"paid"},{event_time:"2026-02-31T00:00:00.000Z"},{order_id:"injected"}]){
    const r=await request({body:JSON.stringify({...event,...patch})}); assert.equal(r.code,400); assert.equal(r.calls.length,0);
  }
  for(const [opts,status] of [[{body:"{"},400],[{body:" ".repeat(16385)},413],[{headers:{"content-length":"999999"}},413],
    [{headers:{"content-type":"text/plain"}},415],[{method:"GET"},405]]){
    const r=await request(opts); assert.equal(r.code,status); assert.equal(r.calls.length,0);
  }
});
test("hosted and unconfigured environments are closed",async()=>{
  for(const patch of [{NODE_ENV:"production"},{VERCEL:"1"},{VERCEL_ENV:"preview"},{EFT_DEV_RECEIVER:""}])
    assert.equal((await request({environment:{...env,...patch}})).code,404);
  assert.equal((await request({environment:{...env,EFT_DEV_SIGNING_KEY:""}})).code,503);
});
test("duplicate, conflicting and unknown storage outcomes use distinct responses",async()=>{
  for(const [outcome,status] of [["duplicate",200],["conflict",409],["unknown",503]])
    assert.equal((await request({outcome})).code,status);
});

test("signature must still be current when the body finishes arriving", async () => {
  const body = JSON.stringify(event);
  let seconds = time;
  async function* delivery() {
    yield Buffer.from(body.slice(0, 10));
    seconds++;
    yield Buffer.from(body.slice(10));
  }
  const response = await request({body, timestamp: time - 300, chunks: delivery(), clock: () => seconds * 1000});
  assert.equal(response.code, 401);
  assert.equal(response.calls.length, 0);
});

test("signed cents must be an integer in the original JSON", async () => {
  const body = JSON.stringify(event).replace('"amount_cents":1500', '"amount_cents":1500.00000000000000001');
  const response = await request({body});
  assert.equal(response.code, 400);
  assert.equal(response.calls.length, 0);
  const nested = JSON.stringify({...event, metadata: {amount_cents: 0.5}});
  assert.equal((await request({body: nested})).code, 201);
});

test("ambiguous field names are rejected before storage", async () => {
  const body = JSON.stringify(event).replace('"status":', '"sta\\u0074us":"pending","status":');
  const response = await request({body});
  assert.equal(response.code, 400);
  assert.equal(response.calls.length, 0);
  const metadata = {notes: [{message: 'text with } and "status": inside'}, {message: "second"}]};
  assert.equal((await request({body: JSON.stringify({...event, metadata})})).code, 201);
});
