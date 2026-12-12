"use strict";
const http = require("node:http");
const {PATH,Rejection,check,single,syntheticAdapter}=require("./transaction-test.cjs");
const LIMIT=8192;
const HOST="127.0.0.1";

function body(req) {
  return new Promise((resolve,reject)=>{
    const chunks=[];
    let size=0;
    const timer=setTimeout(()=>fail(408),3000);
    function fail(status) {
      clearTimeout(timer);
      req.pause();
      reject(new Rejection(status));
    }
    req.on("data",chunk=>{
      size+=chunk.length;
      if (size>LIMIT) return fail(413);
      chunks.push(chunk);
    });
    req.once("end",()=>{clearTimeout(timer);resolve(Buffer.concat(chunks))});
    req.once("error",()=>fail(400));
    req.once("aborted",()=>fail(400));
  });
}

async function persist(pool,raw,identity) {
  const db=await pool.connect();
  let discard=false;
  try {
    await db.query("begin");
    await db.query("set local synchronous_commit=on; set local statement_timeout='5s'; set local lock_timeout='3s'");
    const {issuer,kid,nonce,time}=identity;
    const result=await db.query(
      "select payshap_test.receive($1,$2,$3,$4,$5) as result",[issuer,kid,nonce,time,raw]);
    await db.query("commit");
    return result.rows[0].result;
  } catch (error) {
    try { await db.query("rollback"); } catch { discard=true; }
    throw error;
  } finally { db.release(discard); }
}

async function startReceiver({pool,trust,environment}) {
  if (environment!=="test" || !require("./environment-test.cjs")() ||
      pool.options.host!==HOST || pool.options.database!=="payshap_synthetic" ||
      pool.options.user!=="ps_ingest_fixture") throw Error("Isolated receiver only");
  const {rows:[db]}=await pool.query(`select current_database() as name,current_user as role,
    current_setting('listen_addresses') as address, current_setting('fsync') as durable`);
  if (db.name!=="payshap_synthetic" || db.role!=="ps_ingest_fixture" ||
      db.address!==HOST || db.durable!=="on") throw Error("Unexpected test database");
  const adapter=syntheticAdapter(trust);
  const server=http.createServer({headersTimeout:4000,requestTimeout:5000,
    connectionsCheckingInterval:500,maxHeaderSize:8192},async(req,res)=>{
    const send=(status,result)=>{
      if(res.destroyed || res.writableEnded) return;
      res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store",
        "Connection":"close",...(status===405?{Allow:"POST"}:{})});
      res.end(JSON.stringify(result));
    };
    try {
      check(req.url===PATH && single(req,"host")===HOST+":"+server.address().port,404);
      check(req.method==="POST",405);
      check(/^application\/json(?:; *charset=utf-8)?$/i.test(single(req,"content-type")) &&
        !req.headersDistinct["content-encoding"],415);
      check(Number(req.headers["content-length"]||0)<=LIMIT,413);
      const raw=await body(req);
      const identity=adapter.authenticateDelivery(req,raw);
      adapter.normalize(raw,identity);
      // V1 is already in normal form. Persist the exact bytes we authenticated.
      const result=await persist(pool,raw,identity);
      if (result.error==="stale") throw new Rejection(401);
      if (result.error==="destination") throw new Rejection(422);
      if (result.error==="replay" || result.error==="conflict") throw new Rejection(409);
      if (!result.receiptId) throw Error("No committed receipt");
      send(200,{receiptId:result.receiptId,receivedAt:result.receivedAt});
    } catch(error) {
      const code=error instanceof Rejection?error.status:503;
      send(code,{error:code===503?"temporarily_unavailable":"rejected"});
    }
  });
  server.setTimeout(10000,socket=>socket.destroy());
  await new Promise((resolve,reject)=>server.once("error",reject).listen(0,HOST,resolve));
  return {url:"http://"+HOST+":"+server.address().port+PATH,
    close:()=>new Promise(resolve=>server.close(resolve))};
}
module.exports={startReceiver};
