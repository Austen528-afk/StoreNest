"use strict";
const assert=require("node:assert/strict");
const {Client}=require("../../server/bank-bridge/node_modules/pg");
(async()=>{
  const db=new Client({host:"127.0.0.1",port:55432,database:"bridge_step4_dev",user:"postgres",
    password:process.env.BRIDGE_TEST_PG_PASSWORD});
  await db.connect();
  try {
    const password=process.env.BRIDGE_MATCH_PASSWORD;
    assert.match(password,/^[a-f0-9]{64}$/);
    await db.query("alter role bridge_match_local login password '"+password+"'");
    const orders=await db.query("select count(*)::int from storenest_private.eft_payment_orders");
    assert.equal(orders.rows[0].count,2);
  } finally { await db.end(); }
})().catch(e=>{console.error(e.message);process.exitCode=1;});
