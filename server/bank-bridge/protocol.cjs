"use strict";
const crypto = require("node:crypto");
const PATH = "/api/bank-bridge/v1/evidence";
const ENROLL = "/api/bank-bridge/v1/enroll";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const NONCE = /^[0-9a-f]{32}$/;
const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
class Rejection extends Error {
  constructor(status) { super("request rejected"); this.status = status; }
}
function requireValue(ok, status = 400) { if (!ok) throw new Rejection(status); }

// Closed scalar-only grammar. Decode key escapes BEFORE checking uniqueness.
// Preserve integer lexemes until syntax and safe bounds have been established.
function fields(bytes, permitted) {
  let source;
  try { source = new TextDecoder("utf-8", {fatal:true, ignoreBOM:true}).decode(bytes); }
  catch { throw new Rejection(400); }
  const token = /[\x20\t\r\n]*("(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*"|[{}:,]|null|0|[1-9]\d*)/y;
  function next() {
    const m = token.exec(source);
    requireValue(m);
    return m[1];
  }
  requireValue(next() === "{");
  const result = Object.create(null);
  for (;;) {
    const raw = next();
    requireValue(raw.startsWith('"'));
    const key = JSON.parse(raw);
    requireValue(permitted.includes(key) && !Object.hasOwn(result,key) && next() === ":");
    const value = next();
    requireValue(value === "null" || value.startsWith('"') || /^\d+$/.test(value));
    if (/^\d+$/.test(value)) requireValue(BigInt(value) <= 9007199254740991n);
    result[key] = JSON.parse(value);
    const separator = next();
    if (separator === "}") break;
    requireValue(separator === ",");
  }
  requireValue(/^[\x20\t\r\n]*$/.test(source.slice(token.lastIndex)) &&
    Object.keys(result).length === permitted.length);
  return result;
}
function utc(value) {
  requireValue(typeof value === "string");
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/.exec(value);
  requireValue(match);
  const ms = Date.parse(match[1] + "Z");
  requireValue(Number.isFinite(ms) && new Date(ms).toISOString().slice(0,19) === match[1]);
  return match[1] + "." + (match[2] || "").padEnd(9,"0");
}
function evidence(bytes, now) {
  const e = fields(bytes, ["version","parser_version","evidence_id","source","bank","direction",
    "currency","amount_cents","reference","posted_at","captured_at"]);
  requireValue(e.version === 1 && e.parser_version === 1 && typeof e.evidence_id === "string" && UUID.test(e.evidence_id.toLowerCase()) &&
    e.source === "android_notification" && e.bank === "capitec" && e.currency === "ZAR" &&
    e.direction === "credit" && Number.isSafeInteger(e.amount_cents) && e.amount_cents > 0 &&
    (e.reference === null || /^SN[0-9A-F]{14}$/.test(e.reference)));
  requireValue(utc(e.posted_at) <= utc(e.captured_at) && Date.parse(e.captured_at) <= now + 300000);
  return e;
}
function decoded(value, max) {
  requireValue(typeof value === "string" && value.length > 0 && value.length <= max);
  const b = Buffer.from(value,"base64");
  requireValue(b.toString("base64") === value);
  return b;
}
function publicKey(der) {
  let key;
  try { key = crypto.createPublicKey({key:der,format:"der",type:"spki"}); }
  catch { throw new Rejection(400); }
  requireValue(key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails.namedCurve === "prime256v1"
    && key.export({format:"der",type:"spki"}).equals(der));
  return key;
}
function requestMessage(device, key, ts, nonce, digest) {
  return ["storenest-bridge-synthetic-v1","POST",PATH,device,key,ts,nonce,digest].join("\n");
}
function enrollmentMessage(device,destination,key,token) {
  return ["storenest-bridge-enroll-synthetic-v1","POST",ENROLL,device,destination,key,token].join("\n");
}
function verify(key,message,sig) {
  let valid = false;
  try { valid = crypto.verify("sha256",Buffer.from(message),key,decoded(sig,100)); } catch {}
  requireValue(valid,401);
}
module.exports = {PATH,ENROLL,UUID,HASH,NONCE,sha,Rejection,requireValue,fields,evidence,decoded,
  publicKey,requestMessage,enrollmentMessage,verify};
