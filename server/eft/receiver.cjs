"use strict";
const { createHmac, timingSafeEqual } = require("node:crypto");

const MAX_BYTES = 16384;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const FIELDS = ["event_id","transaction_id","provider","account_id","direction","reference","amount_cents","currency","event_time","status","metadata"];

function validEvent(event, provider, account) {
  return event && Object.keys(event).length === FIELDS.length && FIELDS.every(key=>Object.hasOwn(event,key))
    && event.provider === provider && event.account_id === account && event.direction === "credit"
    && [event.event_id,event.transaction_id].every(id=>typeof id === "string" && ID.test(id))
    && typeof event.reference === "string" && /^[A-Za-z0-9][A-Za-z0-9 /._-]{0,34}$/.test(event.reference)
    && Number.isSafeInteger(event.amount_cents) && event.amount_cents > 0 && event.currency === "ZAR"
    && typeof event.event_time === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(event.event_time)
    && Number.isFinite(Date.parse(event.event_time)) && new Date(event.event_time).toISOString() === event.event_time
    && ["pending","settled","reversed"].includes(event.status)
    && event.metadata !== null && typeof event.metadata === "object" && !Array.isArray(event.metadata);
}

// JSON.parse validates syntax, but discards repeated names and rounds numbers.
// Inspect the tokens of the validated body before accepting signed evidence.
function unambiguousBody(body) {
  const objects = [];
  const tokens = /"(?:\\.|[^"\\])*"\s*:?|[{}]/g;
  for (const match of body.matchAll(tokens)) {
    const token = match[0];
    if (token === "{") objects.push(new Set());
    else if (token === "}") objects.pop();
    else if (token.endsWith(":")) {
      const key = JSON.parse(token.slice(0, -1));
      const keys = objects.at(-1);
      if (keys.has(key)) return false;
      keys.add(key);
      if (objects.length === 1 && key === "amount_cents") {
        const literal = body.slice(match.index + token.length);
        if (!/^\s*[1-9][0-9]*\s*[,}]/.test(literal)) return false;
      }
    }
  }
  return true;
}

async function storeEvent(eventBody, signedAt, signature, token) {
  // Fixed loopback destination. The token grants only the dedicated ingestion RPC.
  const response = await fetch("http://127.0.0.1:54331/rpc/ingest_dev_eft_event", {
    method:"POST", redirect:"error", signal:AbortSignal.timeout(4000),
    headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
    body:JSON.stringify({p_body:eventBody,p_signed_at:signedAt,p_signature:signature})
  });
  if (!response.ok) throw new Error("storage unavailable");
  return response.json();
}

function createReceiver({env=process.env, store=storeEvent, now=Date.now}={}) {
  return async function receive(req,res) {
    const reply=(status,result)=>res.status(status).json({result});
    res.setHeader("Cache-Control","no-store");
    if (env.NODE_ENV!=="development" || env.VERCEL || env.VERCEL_ENV || env.EFT_DEV_RECEIVER!=="enabled")
      return reply(404,"unavailable");
    const key=env.EFT_DEV_SIGNING_KEY, provider=env.EFT_DEV_PROVIDER, account=env.EFT_DEV_ACCOUNT;
    if (!/^[a-f0-9]{64}$/.test(key||"") || !provider || !ID.test(provider) || !account || !ID.test(account) || !env.EFT_DEV_INGEST_TOKEN)
      return reply(503,"unavailable");
    if (req.method!=="POST") { res.setHeader("Allow","POST"); return reply(405,"method_not_allowed"); }
    const h=req.headers;
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h["content-type"]||"") || h["content-encoding"])
      return reply(415,"unsupported_encoding");
    const timestamp=h["x-eft-timestamp"], signature=h["x-eft-signature"];
    if (h["x-eft-source"]!==provider || typeof signature!=="string" || !/^[0-9a-f]{64}$/.test(signature)
        || !/^\d{10}$/.test(timestamp||""))
      return reply(401,"unauthorized");
    if (Number(h["content-length"])>MAX_BYTES) return reply(413,"too_large");
    const chunks=[];
    let size=0;
    try {
      for await (const chunk of req) {
        const bytes=Buffer.from(chunk);
        size+=bytes.length;
        if (size>MAX_BYTES) return reply(413,"too_large");
        chunks.push(bytes);
      }
    } catch { return reply(400,"invalid_body"); }
    if (Math.abs(Math.floor(now()/1000)-Number(timestamp))>300) return reply(401,"unauthorized");
    const bytes=Buffer.concat(chunks);
    const mac=createHmac("sha256",Buffer.from(key,"hex")).update("eft-dev-v1\n"+provider+"\n"+timestamp+"\n").update(bytes).digest();
    if (!timingSafeEqual(mac,Buffer.from(signature,"hex"))) return reply(401,"unauthorized");
    let body;
    try {
      body=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
      if (!validEvent(JSON.parse(body),provider,account) || !unambiguousBody(body)) return reply(400,"invalid_event");
    } catch { return reply(400,"invalid_event"); }
    try {
      const result=await store(body,Number(timestamp),signature,env.EFT_DEV_INGEST_TOKEN);
      if (result==="stored") return reply(201,result);
      if (result==="duplicate") return reply(200,result);
      if (result==="conflict") return reply(409,result);
    } catch { /* A retry uses the same event identity. */ }
    return reply(503,"storage_unavailable");
  };
}
module.exports={createReceiver};
