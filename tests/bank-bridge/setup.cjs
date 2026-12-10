// Initializes ONLY a fresh test database in the fixed loopback test cluster.
"use strict";
const fs=require("node:fs");
const {Client}=require("../../server/bank-bridge/node_modules/pg");
const opts={host:"127.0.0.1",port:55432,user:"postgres",password:process.env.BRIDGE_TEST_PG_PASSWORD};
async function main() {
  if (!opts.password) throw Error("Disposable database credentials required");
  const root=new Client({...opts,database:"postgres"});
  await root.connect();
  try { await root.query("create database bridge_step4_dev"); } finally {await root.end();}
  const db=new Client({...opts,database:"bridge_step4_dev"});
  await db.connect();
  try {
    await db.query(fs.readFileSync("server/bank-bridge/migrations/001_synthetic_receiver.sql","utf8"));
    for (const kind of ["rx","admin","enroll"]) {
      const pass=process.env["BRIDGE_"+kind.toUpperCase()+"_PASSWORD"];
      if (!/^[a-f0-9]{64}$/.test(pass || "")) throw Error("Random test password required");
      await db.query("alter role bridge_"+kind+"_local login password '"+pass+"'");
    }
  } finally { await db.end(); }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
