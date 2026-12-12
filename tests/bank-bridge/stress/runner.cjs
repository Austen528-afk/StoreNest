"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),http=require("node:http"),https=require("node:https"),path=require("node:path");
const {Pool}=require("../../../server/bank-bridge/node_modules/pg");
const {createReceiver}=require("../../../server/bank-bridge/receiver.cjs");
const {openPool}=require("../../../server/bank-bridge/storage.cjs");
const {connect,drain}=require("../../../server/bank-bridge/candidate-worker.cjs");
const {snapshot}=require("../queue-recovery.cjs");
const {prepare,plan}=require("./fixtures.cjs");
const {android,host,sleep}=require("./sources.cjs");

function integer(name,min,max,fallback){
  const n=Number(process.env[name]||fallback);assert.ok(Number.isInteger(n)&&n>=min&&n<=max,name);return n;
}
function distribution(values){
  if(!values.length)return null;
  const sorted=values.sort((a,b)=>a-b), at=q=>sorted[Math.max(0,Math.ceil(q*sorted.length)-1)];
  return {count:sorted.length,median:at(.5),p95:at(.95),p99:at(.99),max:at(1)};
}
const mode=process.argv[2];assert.ok(["android","host"].includes(mode));
const sizes=(process.env.BRIDGE_BURSTS||"1,5,20,40,100,500,1000").split(",").map(Number);
assert.ok(sizes.length<=7 && sizes.every(n=>Number.isInteger(n)&&n>=1&&n<=1000));
const workers=integer("BRIDGE_STRESS_WORKERS",1,8,4), lanes=integer("BRIDGE_HOST_CONCURRENCY",1,16,8);
const dir=path.join(process.env.RUNNER_TEMP||os.tmpdir(),"bridge-stress-"+mode);
fs.mkdirSync(dir,{recursive:true});
const report={mode,sizes,workers,lanes,environment:{node:process.version,kernel:os.release(),arch:os.arch(),cpu:os.cpus()[0].model,
  logicalCpus:os.availableParallelism(),ramBytes:os.totalmem()},bursts:[]};
function save(){fs.writeFileSync(path.join(dir,"results.json"),JSON.stringify(report,null,2));}
async function contention(db){
  const a=await db.connect(),b=await db.connect(),start=performance.now();
  try{
    await a.query("begin");await b.query("begin");await b.query("set local lock_timeout='200ms'");
    await a.query("select pg_advisory_xact_lock(88101)");
    await assert.rejects(b.query("select pg_advisory_xact_lock(88101)"),{code:"55P03"});
    const timeoutMs=performance.now()-start;
    await b.query("rollback");await b.query("begin");await b.query("select pg_advisory_xact_lock(88102)");
    const wait=performance.now();
    const outcomes=await Promise.all([[a,88102],[b,88101]].map(async([c,k])=>{
      try {await c.query("select pg_advisory_xact_lock($1)",[k]);return "acquired";}
      catch(e){return e.code;}finally{await c.query("rollback");}
    }));
    assert.deepEqual(outcomes.sort(),["40P01","acquired"]);
    await a.query("select pg_advisory_xact_lock(88101)");
    return {isolatedLockTimeoutMs:Math.round(timeoutMs),deadlockRecoveryMs:Math.round(performance.now()-wait),deadlocks:1,successfulRetry:1};
  }finally{await Promise.all([a.query("rollback"),b.query("rollback")]);a.release();b.release();}
}
async function dbSample(db){
  return (await db.query(`select (select count(*)::int from pg_stat_activity where datname=current_database()) connections,
    (select count(*)::int from pg_stat_activity where datname=current_database() and wait_event_type='Lock') blocked,
    pg_total_relation_size('bridge.evidence')::float8 evidence_bytes,pg_total_relation_size('bridge.queue')::float8 queue_bytes,
    count(*) filter(where not finished)::int backlog,
    coalesce(extract(epoch from clock_timestamp()-min(queued_at) filter(where not finished)),0)::float8 oldest_s from bridge.queue`)).rows[0];
}
async function main(){
  const db=new Pool({host:"127.0.0.1",port:55432,database:"bridge_step4_dev",user:"postgres",password:process.env.BRIDGE_TEST_PG_PASSWORD});
  const admin=openPool("admin"),pool=connect(),rx=createReceiver(),status={},committed=new Map();
  const receive=(req,res)=>{
    const evidence=req.url.endsWith("/evidence"),end=res.end.bind(res);
    res.end=(body,...args)=>{
      if(evidence){
        status[res.statusCode]=(status[res.statusCode]||0)+1;
        if(res.statusCode===202)committed.set(JSON.parse(body).receipt,Date.now());
      }
      return end(body,...args);
    };rx(req,res);
  };
  const server=mode==="android"?https.createServer({key:fs.readFileSync(process.env.BRIDGE_LAB_DIR+"/key.pem"),
    cert:fs.readFileSync(process.env.BRIDGE_LAB_DIR+"/cert.pem")},receive):http.createServer(receive);
  server.requestTimeout=8000;server.headersTimeout=5000;
  await new Promise(resolve=>server.listen(54335,"127.0.0.1",resolve));
  try {
    const pgResource=await require("./resources.cjs").postgresSampler();
    await prepare(db);report.environment.postgres=(await db.query("show server_version")).rows[0].server_version;
    report.contention=await contention(db);
    const source=mode==="android"?await android(admin):await host(admin,54335,integer("BRIDGE_HOST_DEVICES",1,8,4),lanes);
    report.devices=source.devices.length;report.storagePressure=source.storagePressure;
    if(mode==="host"){
      const before=await snapshot(db);
      report.recovery=await require("./recovery.cjs").recover(db,admin);
      assert.deepEqual(await snapshot(db),before);
    }
    for(const size of sizes){
      const fixtures=await plan(db,size),before=await snapshot(db),baseline=await dbSample(db);
      const result={size,completed:false,resources:{...baseline},beforeRelations:baseline};
      report.bursts.push(result);save();
      const statuses={...status},claims=new Map(),decisions=new Map(),active=new Set(),transactionMs=[],start=Date.now();
      const cpu=process.cpuUsage(),initial=(await db.query("select count(*)::int n from bridge.evidence")).rows[0].n;
      let stopped=false,error;
      const proxy={async query(sql,args){
        const begin=performance.now(),r=await pool.query(sql,args);
        transactionMs.push(performance.now()-begin);
        if(sql.includes("claim_candidates"))for(const {id,token} of r.rows){
          assert.ok(!active.has(id),"Overlap between active leases");active.add(id);claims.set(id,Date.now());
        }
        if(sql.includes("decide_candidate")){
          assert.notEqual(Object.values(r.rows[0])[0],"stale_lease");
          active.delete(args[0]);decisions.set(args[0],Date.now());
        }
        return r;
      }};
      const tasks=Array.from({length:workers},async()=>{try{while(!stopped){if(!await drain(proxy,16))await sleep(125);}}catch(e){error=e;stopped=true;}});
      const pgStart=await pgResource();let previousPg=pgStart,previousHost=cpu,previousTime=pgStart.time;
      const sampling=(async()=>{while(!stopped){
        const pg=await pgResource(),cpuNow=process.cpuUsage();
        const peak=(key,value)=>{result.resources[key]=Math.max(result.resources[key]||0,value);};
        peak("postgresMemoryBytes",pg.memoryBytes);
        if(pg.time>previousPg.time)peak("postgresCpuPct",(pg.cpuUsec-previousPg.cpuUsec)/10/(pg.time-previousPg.time));
        if(pg.time>previousTime)peak("hostCpuPct",(cpuNow.user+cpuNow.system-previousHost.user-previousHost.system)/10/(pg.time-previousTime));
        previousHost=cpuNow;previousTime=pg.time;previousPg=pg;
        result.resources.postgresCpuMs=(pg.cpuUsec-pgStart.cpuUsec)/1000;
        const s=await dbSample(db);
        for(const [k,v] of Object.entries(s))result.resources[k]=Math.max(result.resources[k],v);
        result.resources.hostRssBytes=Math.max(result.resources.hostRssBytes||0,process.memoryUsage.rss());
        const disk=fs.statfsSync(dir);
        result.resources.minRunnerFreeBytes=Math.min(result.resources.minRunnerFreeBytes??Infinity,disk.bavail*disk.bsize);
        await sleep(500);
      }})().catch(e=>{error=e;stopped=true;});
      try {
        const delivered=await source.send(fixtures);
        const deadline=Date.now()+90000;
        while(!error && decisions.size<delivered.rows.length && Date.now()<deadline)await sleep(100);
        if(error)throw error;
        const ids=delivered.rows.map(r=>r.id);
        const dbRows=(await db.query(`select e.evidence_id,e.receipt,e.digest,e.provenance,d.state,d.reason,d.checkout,q.finished
          from bridge.evidence e join bridge.queue q using(receipt) left join bridge.decisions d using(receipt)
          where e.device=any($1::uuid[]) and e.evidence_id=any($2::uuid[])`,[source.devices,ids])).rows;
        const byId=new Map(dbRows.map(row=>[row.evidence_id,row]));
        const diffStatuses=Object.fromEntries(Object.entries(status).map(([k,v])=>[k,v-(statuses[k]||0)]));
        const count=(await db.query("select count(*)::int n from bridge.evidence")).rows[0].n-initial;
        const counts={generated:delivered.posted,room:mode==="android"?ids.length:null,attempts:Object.values(diffStatuses).reduce((a,b)=>a+b,0),
          receipts:new Set(dbRows.map(r=>r.receipt)).size,evidence:count,serverQueue:dbRows.length,decisions:dbRows.filter(r=>r.state).length,
          localAcks:mode==="android"?delivered.rows.filter(r=>r.state==="acknowledged").length:null,missing:size-ids.length,
          backlog:dbRows.filter(r=>!r.finished).length,states:{},http:diffStatuses};
        counts.retries=counts.attempts-count;result.counts=counts;
        result.android=mode==="android"?Object.fromEntries(Object.entries(delivered).filter(([k])=>k!=="rows")):null;
        const records=[];
        for(const row of delivered.rows){
          const d=byId.get(row.id);
          assert.ok(d&&d.finished&&row.state==="acknowledged");
          assert.equal(row.digest,d.digest);assert.equal(row.receipt,d.receipt);assert.equal(d.provenance,"synthetic_unverified");
          counts.states[d.state]=(counts.states[d.state]||0)+1;
          assert.equal(d.state,fixtures[row.index].expected,"candidate class at synthetic index "+row.index);
          assert.ok(row.attempts.length && row.attemptCount===row.attempts.length);
          const first=row.attempts[0],received=committed.get(d.receipt),claim=claims.get(d.receipt),decision=decisions.get(d.receipt);
          assert.ok(received && claim && decision);
          records.push({index:row.index,callback:row.capture?.[0],writeStart:row.capture?.[1],roomCommit:row.capture?.[2],
            scheduleSubmitted:row.capture?.[3],generated:row.generated,firstAttempt:first,attempts:row.attempts,
            serverCommitObserved:received,ack:row.ack,claimObserved:claim,decisionCommitObserved:decision});
        }
        assert.equal(ids.length,new Set(ids).size);
        assert.deepEqual([counts.generated,ids.length,counts.receipts,counts.evidence,counts.serverQueue,counts.decisions],[size,size,size,size,size,size]);
        assert.equal(counts.attempts,delivered.rows.reduce((n,r)=>n+r.attemptCount,0));assert.equal(active.size,0);
        const after=await snapshot(db);assert.deepEqual(after,before);
        result.unchangedFinancialTables=Object.keys(after).length;
        const at=r=>r.callback??r.generated,finish=r=>Math.max(r.decisionCommitObserved,r.ack);
        const elapsed=Math.max(1,Math.max(...records.map(finish))-Math.min(...records.map(at)));
        result.throughput=size*1000/elapsed;
        result.latencyMs=distribution(records.map(r=>finish(r)-at(r)));
        result.roomWriteMs=distribution(records.filter(r=>r.writeStart!=null).map(r=>r.roomCommit-r.writeStart));
        result.queueWaitMs=distribution(records.map(r=>r.firstAttempt-(r.roomCommit??r.generated)));
        result.candidateMs=distribution(records.map(r=>r.decisionCommitObserved-r.claimObserved));
        result.retryDelayMs=distribution(records.flatMap(r=>r.attempts.slice(1).map((t,i)=>t-r.attempts[i])));
        result.workerQueryMs=distribution(transactionMs);
        result.hostCpuMs=Object.values(process.cpuUsage(cpu)).reduce((a,b)=>a+b,0)/1000;
        result.wallMs=Date.now()-start;
        result.targetMet=size<100 || (result.throughput>=0.5 && result.latencyMs.p99<=size*1500+60000);
        result.completed=true;
        fs.writeFileSync(path.join(dir,"stages-"+size+".json"),JSON.stringify(records));
        console.log("BURST",JSON.stringify(result));
      }finally{stopped=true;await Promise.all([...tasks,sampling]);save();}
    }
  }finally{await new Promise(resolve=>server.close(resolve));await rx.close();await Promise.all([db.end(),admin.end(),pool.end()]);}
}
main().catch(e=>{report.error=e.message;console.error("Stress failure",e.message);process.exitCode=1;}).finally(()=>{
  save();
  const lines=["# Synthetic "+mode+" results","","|Size|Receipts|Decisions|Retries|obs/s|p99 ms|","|---:|---:|---:|---:|---:|---:|",
    ...report.bursts.map(b=>[b.size,b.counts?.receipts,b.counts?.decisions,b.counts?.retries,b.throughput?.toFixed(2),b.latencyMs?.p99].join("|"))];
  fs.writeFileSync(path.join(dir,"summary.md"),lines.join("\n"));
  if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,lines.join("\n")+"\n");
});
