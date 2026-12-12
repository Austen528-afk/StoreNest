"use strict";
// Always initialise a fresh, loopback-only database inside a private directory.
// Never consume DATABASE_URL, Supabase keys or an existing server.
const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const {Pool} = require("pg");
const read = name => fs.readFileSync(path.join(__dirname,name),"utf8");
module.exports = async (run,{receiver=false,matching=false,accounting=false,handoff=false,report=console.log}={}) => {
  if (!require("../../server/payshap/environment-test.cjs")()) throw Error("Isolated test environment required");
  if (handoff && (handoff!==true || !accounting)) throw Error("Handoff requires isolated accounting");
  if (accounting && (accounting!==true || !matching)) throw Error("Accounting requires isolated matching");
  if (matching && (matching!==true || !receiver || process.env.NODE_ENV!=="test" || process.env.VERCEL))
    throw Error("Synthetic matching only");
  const dir = fs.mkdtempSync(path.join(process.platform==="win32" ? require("node:os").tmpdir() : "/tmp","snps-"));
  const data = path.join(dir,"data");
  const exec = (bin,...args) => execFileSync(path.join(process.env.PG_BIN || "",bin),
    ["-D",data,...args],{stdio:"pipe"});
  const password = require("node:crypto").randomBytes(32).toString("hex");
  const host = "127.0.0.1";
  const port = await new Promise((resolve,reject) => {
    const probe = require("node:net").createServer().once("error",reject);
    probe.listen(0,host,()=>{ const n=probe.address().port; probe.close(()=>resolve(n)); });
  });
  const options = {host,port,password,user:"postgres",ssl:false,max:16};
  let started = false, admin, db;
  try {
    fs.writeFileSync(dir+"/pw",password+"\n",{mode:0o600});
    exec("initdb","-U","postgres","-A","scram-sha-256","--pwfile="+dir+"/pw","--no-locale","-E","UTF8");
    exec("pg_ctl","-l",dir+"/postgres.log","-o","-c track_commit_timestamp=on -h 127.0.0.1 -p "+port+" -c unix_socket_directories=''","-w","start");
    started = true;
    admin = new Pool({...options,database:"postgres"});
    await admin.query("create database payshap_synthetic");
    db = new Pool({...options,database:"payshap_synthetic"});
    const migration = read("migrations/20261212000100_expected_payments.sql");
    const client = await db.connect();
    try {
      const {rows:[info]} = await client.query("select version(),current_setting('listen_addresses') as listen");
      report(info);
      if (info.listen !== host) throw Error("unexpected TCP listener");
      await client.query(read("../postgres/storefront-financial-baseline.sql"));
      const checkout = read("../postgres/storefront-checkout-baseline.sql");
      await client.query(checkout.slice(checkout.indexOf("CREATE TABLE public.business_items"),
        checkout.indexOf("CREATE TABLE public.storefront_orders")));
      // Only this ephemeral copy admits the new method. Keep the shared baseline intact.
      await client.query(`alter table public.storefront_orders drop constraint storefront_orders_payment_method_check,
        add check(payment_method in ('card','pay_on_collection','payshap'))`);
      await require("node:assert/strict").rejects(client.query(migration),/isolated PayShap/);
      await client.query("rollback");
      await client.query("set storenest.fixture='payshap_v1'");
      await client.query(migration);
      if (receiver) await client.query(read("migrations/20261212000200_transaction_receiver.sql"));
      if (matching) {
        await client.query("set storenest.matching='enabled'");
        await client.query(read("migrations/20261212000300_matching.sql"));
      }
      if (accounting) {
        await client.query("set storenest.accounting='enabled'");
        await client.query(read("migrations/20261212000400_accounting.sql"));
      }
      if (handoff) {
        await client.query("set storenest.handoff='enabled'");
        await client.query(read("migrations/20261212000500_handoff.sql"));
      }
    } finally {client.release()}
    const secret = require("node:crypto").randomBytes(32).toString("hex");
    await db.query("create role ps_fixture login noinherit password '"+secret+"' in role ps_backend");
    const backend = new Pool({...options,user:"ps_fixture",password:secret,database:"payshap_synthetic"});
    let ingest,detector,ledger,consumer;
    try {
      if (receiver) {
        const key = require("node:crypto").randomBytes(32).toString("hex");
        await db.query("create role ps_ingest_fixture login inherit password '"+key+"' in role ps_ingest");
        ingest = new Pool({...options,user:"ps_ingest_fixture",password:key,database:"payshap_synthetic",
          connectionTimeoutMillis:3000,application_name:"synthetic-ingestion"});
      }
      if (matching) {
        const key = require("node:crypto").randomBytes(32).toString("hex");
        await db.query("create role ps_detector_fixture login inherit password '"+key+"' in role ps_detector");
        detector = new Pool({...options,user:"ps_detector_fixture",password:key,database:"payshap_synthetic",
          max:24,connectionTimeoutMillis:5000,application_name:"synthetic-detector"});
      }
      if (accounting) {
        const key = require("node:crypto").randomBytes(32).toString("hex");
        await db.query("create role ps_books_fixture login inherit password '"+key+"' in role ps_books");
        ledger = new Pool({...options,user:"ps_books_fixture",password:key,database:"payshap_synthetic",max:24});
      }
      if (handoff) {
        const key = require("node:crypto").randomBytes(32).toString("hex");
        await db.query("create role sn_consumer_fixture login inherit password '"+key+"' in role sn_consumer");
        consumer = new Pool({...options,user:"sn_consumer_fixture",password:key,database:"payshap_synthetic",max:24});
      }
      await run(db,backend,ingest,detector,ledger,consumer);
    } finally {
      if (consumer) await consumer.end();
      if (ledger) await ledger.end();
      if (detector) await detector.end();
      if (ingest) await ingest.end();
      await backend.end();
    }
  } finally {
    if (!started && fs.existsSync(dir+"/postgres.log")) console.error(fs.readFileSync(dir+"/postgres.log","utf8"));
    if (db) await db.end();
    if (admin) await admin.end();
    if (started) exec("pg_ctl","-m","smart","-w","stop");
    fs.rmSync(dir,{recursive:true,force:true});
  }
};
