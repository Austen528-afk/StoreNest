"use strict";
const assert=require("node:assert/strict");
const http=require("node:http");
const {execFileSync}=require("node:child_process");
const {createHmac,randomBytes}=require("node:crypto");
const sql=query=>execFileSync("psql",["-XAt","-v","ON_ERROR_STOP=1","-c",query],{encoding:"utf8"}).trim();
const encode=value=>Buffer.from(JSON.stringify(value)).toString("base64url");
function token(role) {
  const claims=encode({alg:"HS256",typ:"JWT"})+"."+encode({role,exp:Math.floor(Date.now()/1000)+120});
  return claims+"."+createHmac("sha256",process.env.PGRST_JWT_SECRET).update(claims).digest("base64url");
}
async function run(){
  Object.assign(process.env,{NODE_ENV:"development",EFT_DEV_RECEIVER:"enabled",EFT_DEV_PROVIDER:"local-test",
    EFT_DEV_ACCOUNT:"fixture-account",EFT_DEV_SIGNING_KEY:randomBytes(32).toString("hex"),EFT_DEV_INGEST_TOKEN:token("eft_dev_ingestor")});
  const api=require("../../api/paystack.js");
  const route=require("../../vercel.json").rewrites.find(r=>r.source==="/api/eft/webhook");
  const server=http.createServer((req,res)=>{
    if(req.url!==route.source){res.writeHead(404).end();return;}
    req.query=Object.fromEntries(new URL(route.destination,"http://localhost").searchParams);
    res.status=code=>{res.statusCode=code;return res;};
    res.json=body=>res.end(JSON.stringify(body));
    api(req,res);
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const financialSnapshot=()=>sql("select jsonb_build_array((select jsonb_agg(o order by o.id) from public.storefront_orders o),(select jsonb_agg(p order by p.id) from storenest_private.expected_eft_payments p))");
  try {
    const before=financialSnapshot();
    const reference=sql("select reference from storenest_private.expected_eft_payments where amount_cents=3500 limit 1");
    const event={event_id:"development-1",transaction_id:"external-1",account_id:"fixture-account",provider:"local-test",
      direction:"credit",amount_cents:3500,currency:"ZAR",reference,event_time:"2026-12-10T10:00:00.000Z",status:"settled",metadata:{test:true}};
    const signedAt=Math.floor(Date.now()/1000);
    async function post(value, interrupt=false){
      const body=JSON.stringify(value,null,2);
      const sig=createHmac("sha256",Buffer.from(process.env.EFT_DEV_SIGNING_KEY,"hex"))
        .update("eft-dev-v1\nlocal-test\n"+signedAt+"\n"+body).digest("hex");
      if (interrupt) {
        await new Promise((resolve,reject) => {
          const partial = http.request({hostname:"127.0.0.1",port:server.address().port,path:route.source,method:"POST",
            headers:{"content-type":"application/json","content-length":Buffer.byteLength(body),
              "x-eft-source":"local-test","x-eft-signature":sig,"x-eft-timestamp":String(signedAt)}});
          partial.on("error",error => { if (error.code!=="ECONNRESET") reject(error); });
          server.once("request",request => request.once("data",() => {
            request.once("aborted",resolve);
            partial.destroy();
          }));
          partial.write(body.slice(0,32));
        });
        return;
      }
      const res=await fetch("http://127.0.0.1:"+server.address().port+route.source,{method:"POST",body,
        headers:{"content-type":"application/json","x-eft-source":"local-test","x-eft-signature":sig,"x-eft-timestamp":String(signedAt)}});
      return res.status;
    }
    await post(event,true);
    assert.equal(sql("select count(*) from storenest_private.development_eft_events"),"0");
    const statuses=await Promise.all(Array.from({length:8},()=>post(event)));
    assert.deepEqual(statuses.sort(),[200,200,200,200,200,200,200,201]);
    assert.equal(await post({...event,amount_cents:25}),409);
    assert.equal(await post({...event,event_id:"second-id"}),409);
    assert.equal(sql("select count(*) from storenest_private.development_eft_events"),"1");
    assert.equal(sql("select authenticated_body from storenest_private.development_eft_events"),JSON.stringify(event,null,2));
    assert.equal(sql("select processing_state || '/' || evidence_type from storenest_private.development_eft_events"),"received/development");
    const forbidden=await fetch("http://127.0.0.1:54331/rpc/ingest_dev_eft_event",{method:"POST",
      headers:{Authorization:"Bearer "+token("authenticated"),"content-type":"application/json"},
      body:JSON.stringify({p_body:JSON.stringify(event),p_signed_at:signedAt,p_signature:"0".repeat(64)})});
    assert.ok([401,403,404].includes(forbidden.status));
    assert.equal(financialSnapshot(),before);
    console.log("PASS authenticated HTTP to PostgREST to PostgreSQL, concurrent replay, conflicts, audit bytes, customer denial and financial isolation");
  } finally { await new Promise(resolve=>server.close(resolve)); }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
