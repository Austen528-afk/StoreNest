"use strict";
const assert=require("node:assert/strict");
const {Client}=require("../../server/bank-bridge/node_modules/pg");
(async()=>{
  const db=new Client({host:"127.0.0.1",port:55432,database:"bridge_step4_dev",user:"postgres",
    password:process.env.BRIDGE_TEST_PG_PASSWORD});
  await db.connect();
  try {
    const password=process.env.BRIDGE_MATCH_PASSWORD;
    if (!/^[a-f0-9]{64}$/.test(password||"")) throw Error("Missing disposable matcher credential");
    await db.query("alter role bridge_match_local login password '"+password+"'");
    const review=process.env.BRIDGE_REVIEW_PASSWORD;
    if (!/^[a-f0-9]{64}$/.test(review||"")) throw Error("Missing disposable review credential");
    await db.query("alter role bridge_review_local login password '"+review+"'");
    const orders=await db.query("select count(*)::int from storenest_private.eft_payment_orders");
    assert.equal(orders.rows[0].count,2);
  } finally { await db.end(); }
})().catch(e=>{console.error(e.message);process.exitCode=1;});
