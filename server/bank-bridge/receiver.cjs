"use strict";
const P = require("./protocol.cjs");
const {enabled,openPool,one} = require("./storage.cjs");
const {requireValue} = P;
const headerNames = ["device","key","algorithm","timestamp","nonce","signature"].map(x=>"x-bridge-"+x);
function checkHeaders(req, isEvidence) {
  requireValue(req.rawHeaders.length <= 64);
  const seen = new Set();
  for (let i=0;i<req.rawHeaders.length;i+=2) {
    const name=req.rawHeaders[i].toLowerCase();
    requireValue(!seen.has(name));
    seen.add(name);
    if (name.startsWith("x-bridge-")) requireValue(isEvidence && headerNames.includes(name));
  }
  const h=req.headers;
  requireValue(!seen.has("transfer-encoding") || (!seen.has("content-length") && h["transfer-encoding"]==="chunked"));
  requireValue(!seen.has("trailer"));
  requireValue(/^application\/json(?:;\s*charset=utf-8)?$/i.test(h["content-type"] || "") && !h["content-encoding"],415);
  requireValue(!h["content-length"] || Number(h["content-length"])<=4096,413);
  if (isEvidence) requireValue(headerNames.every(n=>typeof h[n]==="string") &&
    h["x-bridge-algorithm"]==="ES256-DER" && P.UUID.test(h["x-bridge-device"]) &&
    P.HASH.test(h["x-bridge-key"]) && P.NONCE.test(h["x-bridge-nonce"]) &&
    /^\d{10}$/.test(h["x-bridge-timestamp"]),401);
}
async function readBody(req) {
  const chunks=[];
  let size=0;
  // Keep the socket available for a 413 when a chunked body exceeds the bound.
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    size+=chunk.length;
    requireValue(size<=4096,413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function createReceiver({env=process.env,now=Date.now,connect=openPool}={}) {
  const pools=new Map(), buckets=new Map();
  function pool(kind) {
    if (!pools.has(kind)) pools.set(kind,connect(kind,env));
    return pools.get(kind);
  }
  const counts={enrollmentFailures:0,authRejections:0,rateLimited:0,storageFailures:0,conflicts:0};
  async function receive(req,res) {
    const reply=(status,receipt,identity)=>{
      if (status>=400 && req.url===P.ENROLL) counts.enrollmentFailures++;
      if (status===401) counts.authRejections++;
      if (status===429) counts.rateLimited++;
      if (status===503) counts.storageFailures++;
      if (status===409) counts.conflicts++;
      res.statusCode=status;
      res.setHeader("Content-Type","application/json");
      res.setHeader("Cache-Control","no-store");
      if(status===429) res.setHeader("Retry-After","60");
      if(!req.complete) res.setHeader("Connection","close");
      res.end(JSON.stringify(receipt?{receipt,provenance:"synthetic_unverified",...identity}:{status}));
    };
    try {
      const ip=req.socket?.remoteAddress;
      requireValue(enabled(env) && ["127.0.0.1","::1","::ffff:127.0.0.1"].includes(ip) &&
        /^(127\.0\.0\.1|localhost|\[::1\])(:[0-9]{1,5})?$/.test(req.headers.host || "") &&
        !req.headers.forwarded && !Object.keys(req.headers).some(k=>k.startsWith("x-forwarded-")),404);
      const isEvidence=req.url===P.PATH;
      requireValue(isEvidence || (req.url===P.ENROLL && env.BRIDGE_DEV_ENROLLMENT==="enabled"),404);
      requireValue(req.method==="POST",405);
      const minute=Math.floor(now()/60000);
      const bucket=buckets.get(ip);
      const usage=bucket?.minute===minute?bucket:{minute,count:0};
      buckets.set(ip,usage);
      requireValue(++usage.count<=240,429);
      checkHeaders(req,isEvidence);
      const bytes=await readBody(req);
      if (!isEvidence) {
        const e=P.fields(bytes,["device","destination","key","token","spki","proof"]);
        requireValue(P.UUID.test(e.device)&&P.UUID.test(e.destination)&&P.HASH.test(e.key)&&P.HASH.test(e.token));
        const der=P.decoded(e.spki,256);
        requireValue(P.sha(der)===e.key,401);
        P.verify(P.publicKey(der),P.enrollmentMessage(e.device,e.destination,e.key,e.token),e.proof);
        const ok=await one(pool("enroll"),"select bridge.redeem($1,$2,$3,$4,$5) result",
          [P.sha(e.token),e.device,e.destination,e.key,der]);
        return reply(ok?201:401);
      }
      const h=req.headers, device=h["x-bridge-device"], key=h["x-bridge-key"];
      const ts=h["x-bridge-timestamp"], nonce=h["x-bridge-nonce"];
      requireValue(Math.abs(Math.floor(now()/1000)-Number(ts))<=300,401);
      const e=P.evidence(bytes,now());
      const db=pool("rx");
      const der=await one(db,"select bridge.key_for($1,$2) result",[device,key]);
      requireValue(der,401);
      const digest=P.sha(bytes);
      P.verify(P.publicKey(der),P.requestMessage(device,key,ts,nonce,digest),h["x-bridge-signature"]);
      const result=await one(db,"select bridge.accept($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) result",
        [device,key,ts,nonce,e.evidence_id,digest,e.amount_cents,e.reference,e.posted_at,e.captured_at]);
      return reply(result.status,result.receipt,{evidence_id:e.evidence_id,body_sha256:digest});
    } catch (err) { return reply(err instanceof P.Rejection ? err.status : 503); }
  }
  receive.metrics=()=>({...counts});
  receive.close=()=>Promise.all([...pools.values()].map(p=>p.end()));
  return receive;
}
module.exports={createReceiver};
