"use strict";
// StoreNest synthetic wire contract only. No provider protocol or live key support.
const {verify} = require("node:crypto");
const {TextDecoder} = require("node:util");
const PATH = "/api/payshap/transactions";
const AUDIENCE = "StoreNest-PayShap-test-v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LABEL = /^[a-z][a-z0-9-]{0,39}$/;
const REQUIRED = ["schemaVersion","environment","provider","eventId","transactionId",
  "type","direction","status","amountCents","currency","destinationId","destinationVersion",
  "occurredAt","providerAt"];
const combinations = new Set([
  "request/outgoing/created","request/outgoing/approved",
  "credit/incoming/notified","credit/incoming/pending","credit/incoming/failed",
  "credit/incoming/confirmed","reversal/outgoing/reversed",
  "correction/incoming/corrected","correction/outgoing/corrected"
]);
class Rejection extends Error {
  constructor(status) { super("Rejected"); this.status=status; }
}
function check(condition,status=422) {
  if (!condition) throw new Rejection(status);
}
function instant(value) {
  return typeof value==="string" && /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString()===value;
}
function single(req,name) {
  const values=req.headersDistinct[name];
  return values?.length===1 ? values[0] : null;
}

// Adapter boundary: authenticate the transport, then validate and normalize evidence.
function syntheticAdapter(trust) {
  return {
    authenticateDelivery(req,raw) {
      const [issuer,kid,time,nonce,signature]=["issuer","key","time","nonce","signature"]
        .map(name=>single(req,"x-ps-"+name));
      check(issuer && LABEL.test(issuer) && kid && LABEL.test(kid) &&
        time && /^\d{10}$/.test(time) && nonce && UUID.test(nonce) &&
        signature && /^[A-Za-z0-9_-]{86}$/.test(signature),401);
      const key=trust.get(issuer)?.get(kid);
      check(key?.active===true && key.environment==="test" &&
        key.publicKey?.type==="public" && key.publicKey.asymmetricKeyType==="ed25519" &&
        Math.abs(Math.floor(Date.now()/1000)-Number(time))<=120,401);
      const bytes=Buffer.from(signature,"base64url");
      const context=[AUDIENCE,req.method,req.url,issuer,kid,time,nonce,""].join("\n");
      check(bytes.toString("base64url")===signature &&
        verify(null,Buffer.concat([Buffer.from(context),raw]),key.publicKey,bytes),401);
      return {issuer,kid,nonce,time,provider:key.provider};
    },
    normalize(raw,identity) {
      let event;
      try {
        event=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw));
        // Compact JSON only. Reject duplicate keys, rounded decimals and exponent notation.
        check(Buffer.from(JSON.stringify(event)).equals(raw),400);
      } catch { throw new Rejection(400); }
      check(event && typeof event==="object" && !Array.isArray(event) &&
        REQUIRED.every(k=>Object.hasOwn(event,k)) &&
        Object.keys(event).every(k=>REQUIRED.includes(k) || k==="reference"));
      check(event.schemaVersion===1 && event.environment==="test" &&
        event.provider===identity.provider && ["fixture-a","fixture-b"].includes(event.provider));
      for (const id of [event.eventId,event.transactionId,event.destinationId])
        check(typeof id==="string" && UUID.test(id));
      check([event.type,event.direction,event.status].every(v=>typeof v==="string" && LABEL.test(v)) &&
        combinations.has([event.type,event.direction,event.status].join("/")));
      check(event.currency==="ZAR" && Number.isSafeInteger(event.amountCents) &&
        event.amountCents>0 && event.amountCents<=999999999999 &&
        Number.isInteger(event.destinationVersion) && event.destinationVersion>0 &&
        event.destinationVersion<=2147483647);
      check(instant(event.occurredAt) && instant(event.providerAt) &&
        event.occurredAt<=event.providerAt && Date.parse(event.providerAt)<=Date.now()+120000);
      if (Object.hasOwn(event,"reference"))
        check(typeof event.reference==="string" && /^[A-Z0-9]{1,32}$/.test(event.reference));
      return event;
    }
  };
}
module.exports={PATH,AUDIENCE,Rejection,check,single,syntheticAdapter};
