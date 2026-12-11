"use strict";
const {randomBytes} = require("node:crypto");
const {sha,UUID,HASH,requireValue} = require("./protocol.cjs");
function enabled(env) {
  return env.NODE_ENV === "development" && env.BRIDGE_DEV_RECEIVER === "enabled" &&
    !["VERCEL","VERCEL_ENV","VERCEL_URL","AWS_LAMBDA_FUNCTION_NAME","K_SERVICE","NETLIFY","RENDER"]
      .some(k => Object.hasOwn(env,k));
}
const roles = {rx:"bridge_rx_local",enroll:"bridge_enroll_local",admin:"bridge_admin_local",review:"bridge_review_local"};
function openPool(kind,env = process.env) {
  if (!enabled(env) || !Object.hasOwn(roles,kind) ||
      (kind !== "rx" && kind !== "review" && env.BRIDGE_DEV_ENROLLMENT !== "enabled")) throw Error("disabled");
  const password = env["BRIDGE_" + kind.toUpperCase() + "_PASSWORD"];
  if (!password) throw Error("missing local credential");
  const {Pool} = require("pg");
  const pool = new Pool({host:"127.0.0.1",port:55432,database:"bridge_step4_dev",user:roles[kind],
    password,ssl:false,max:4,connectionTimeoutMillis:2000,idleTimeoutMillis:5000,
    options:"-c synchronous_commit=on -c statement_timeout=4000 -c lock_timeout=3000"});
  pool.on("error", () => {}); // Idle connections may disappear during local database restarts.
  return pool;
}
async function one(pool,sql,args=[]) { return (await pool.query(sql,args)).rows[0].result; }
async function issue(pool,destination,key,rotate=null) {
  requireValue(UUID.test(destination) && HASH.test(key) && (rotate===null || UUID.test(rotate)));
  const token=randomBytes(32).toString("hex");
  const device=await one(pool,"select bridge.issue($1,$2,$3,$4) result",[destination,key,sha(token),rotate]);
  return {device,destination,key,token};
}
module.exports={enabled,openPool,one,issue};
