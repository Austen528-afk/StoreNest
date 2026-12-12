"use strict";
const assert=require("node:assert/strict");
const {randomUUID:uuid}=require("node:crypto");
const {setTimeout:wait}=require("node:timers/promises");
const fs=require("node:fs");
const {accountingFixture}=require("./simulator.cjs");
const fixtures=require("./fixtures.cjs");
const {startDetector}=require("../../server/payshap/detector-test.cjs");
const sweep=require("../../server/payshap/accounting-test.cjs");
const checks=[];
function check(name,value){assert.ok(value,name);checks.push(name)}
async function until(fn){
  for(let i=0;i<400;i++){const v=await fn();if(v)return v;await wait(15)}
  throw Error("timeout: "+fn);
}
async function test(db,backend,detector,{deliver},books){
  const f=await fixtures(db,backend);
  const {query,one,execute,alice,bob}=f;
  const shops=[],pubs=[uuid(),uuid(),null,uuid()];
  for(let i=0;i<4;i++){
    const id=i?uuid():f.store,owner=uuid(),pub=pubs[i];
    if(pub)await query("insert into public.publisher_profiles values($1,$2,'Synthetic',$3)",[pub,uuid(),i===3?"inactive":"active"]);
    await query("insert into public.business_owner_profiles values($1,'Synthetic',$2)",[owner,pub]);
    if(i)await query("insert into public.businesses values($1,$2,'Synthetic')",[id,owner]);
    else await query("update public.businesses set owner_id=$1 where id=$2",[owner,id]);
    shops.push({id,owner,pub});
  }
  const detectorTask=await startDetector(detector,{workers:6,interval:10,enabled:true});
  const post=async(k,pool=books)=>(await pool.query("select payshap_test.book($1) as id",[k])).rows[0].id;
  const run=()=>sweep(books,{enabled:true});
  async function sale(cents=10000,index=0,user=alice){
    const item=uuid(),shop=shops[index],price=Math.floor(cents/100)+"."+String(cents%100).padStart(2,"0");
    await query("insert into public.business_items(id,business_id,name,price) values($1,$2,'Synthetic',$3)",[item,shop.id,price]);
    const order=await one("insert into public.storefront_orders(business_id,customer_user_id,payment_method,payment_status,items,subtotal) values($1,$2,'payshap','unpaid',$3,$4) returning id as \"order\","+f.versionSql,
      [shop.id,user===alice?f.owner:f.other,JSON.stringify([{item_id:item,quantity:1}]),price]);
    const p=await execute(user,"create",{...order,request:uuid()});
    return {p,shop,user,cents,order:order.order,tx:uuid()};
  }
  let version=1;
  function event(s,patch={}){
    const now=new Date().toISOString();
    return {schemaVersion:1,environment:"test",provider:"fixture-a",eventId:uuid(),transactionId:s.tx,
      type:"credit",direction:"incoming",status:"confirmed",reference:s.p.reference,amountCents:s.cents,
      currency:"ZAR",destinationId:f.dest,destinationVersion:version,occurredAt:now,providerAt:now,...patch};
  }
  async function send(e,status=200){
    const [r]=await deliver(e);assert.equal(r.status,status);
    if(status===200)return until(()=>one("select reason from payshap_test.decisions where receipt_id=$1",[r.receipt]));
  }
  async function verify(s){
    s.event=event(s);assert.equal((await send(s.event)).reason,"matched");
    s.k=(await one("select id from payshap_test.confirmations where attempt_id=$1",[s.p.id])).id;
    return s;
  }
  const reverse=s=>send(event(s,{type:"reversal",direction:"outgoing",status:"reversed"}));
  const count=async s=>Number((await one("select count(*) from payshap_test.receipts where order_id=$1",[s.order])).count);
  const parallel=(n,fn)=>Promise.all(Array.from({length:n},(_,i)=>fn(i)));
  try{
    await assert.rejects(sweep(books),/Isolated/);
    await assert.rejects(sweep(detector,{enabled:true}),/Isolated/);
    check("Unknown confirmation blocked",await post(uuid())===null);
    const amounts=[1,10,100,1000,10000,24950,100000,1000000],samples=[];
    for(let i=0;i<amounts.length;i++){
      const s=await verify(await sale(amounts[i],i%4,i<4?alice:bob));
      const batch=await run();
      assert.equal(batch.receipts.length,1);
      const r=await one(`select gross::int,policy,r.status as accounting, o.payment_status as order_status,
        a.status as attempt,business_id_snapshot, referral,publisher_status,
        (select cents::int from payshap_test.journal where posting=r.id and side='debit') as debit,
        (select cents::int from payshap_test.journal where posting=r.id and side='credit') as credit
        from payshap_test.receipts r join public.storefront_orders o on o.id=r.order_id
        join payshap_test.attempts a on a.id=r.attempt_id
        join (select *,business_id as business_id_snapshot from payshap_test.contexts) x on x.attempt_id=r.attempt_id
        where r.id=$1`,batch.receipts);
      check("Balanced suspense "+s.cents,r.gross===s.cents && r.credit===r.gross && r.debit===r.gross &&
        r.accounting==="suspense" && r.attempt==="matched" && r.order_status==="unpaid" &&
        r.referral===s.shop.pub && r.business_id_snapshot===s.shop.id);
      samples.push({...r,platformFee:null,providerFee:0,business:0,publisher:0,netRevenue:0,other:0,allocated:0,unallocated:r.credit});
    }
    console.log("PASS eight suspense values");
    const dup=await verify(await sale());
    await send(dup.event);
    const ids=await parallel(24,()=>post(dup.k));
    check("24 requests and duplicate event",ids[0] && new Set(ids).size===1 && await count(dup)===1);
    const w=await verify(await sale());
    const clients=await parallel(24,()=>books.connect());
    try {
      const result=await parallel(24,i=>sweep(clients[i],{enabled:true}));
      const receipts=result.flatMap(r=>r.receipts);
      check("24 workers one confirmation",receipts.length>0 && new Set(receipts).size===1 &&
        result.every(r=>!r.failed.length) && await count(w)===1);
    } finally{for(const c of clients)c.release()}
    const many=await parallel(64,async i=>verify(await sale(24950,0,i%2?alice:bob)));
    const posted=await parallel(64,i=>post(many[i].k));
    check("64 concurrent same shop and referral, two customers",new Set(posted).size===64 && !posted.includes(null));
    check("No duplicate acknowledgement",await post(many[0].k)===posted[0] && !(await run()).receipts.length);
    console.log("PASS concurrency");
    const interrupt=await verify(await sale());
    const c=await books.connect();
    await c.query("begin");await post(interrupt.k,c);
    c.release(true);
    check("Worker disconnected before commit",!!await post(interrupt.k) && await count(interrupt)===1);
    const lost=await verify(await sale());
    await post(lost.k);
    check("Lost response after commit",!!await post(lost.k) && await count(lost)===1);
    for(const [table,when] of [["receipts","true"],["journal","new.account='unallocated_liability'"]]){
      const s=await verify(await sale());
      await query(`create function payshap_test.fault() returns trigger language plpgsql as $$
        begin raise exception 'transient'; end $$;
        create trigger fail before insert on payshap_test.${table} for each row when (${when}) execute function payshap_test.fault()`);
      await assert.rejects(post(s.k),/transient/);
      check("Rollback at "+table,await count(s)===0);
      await query(`drop trigger fail on payshap_test.${table};drop function payshap_test.fault()`);
      check("Recovered "+table,!!await post(s.k));
    }
    const broken=await verify(await sale());
    await query(`create function payshap_test.skip_credit() returns trigger language plpgsql as $$
      begin return null; end $$;
      create trigger incomplete before insert on payshap_test.journal for each row
      when (new.account='unallocated_liability') execute function payshap_test.skip_credit()`);
    await assert.rejects(post(broken.k),/unbalanced receipt/);
    check("Deferred balance constraint rejects missing credit",await count(broken)===0);
    await query("drop trigger incomplete on payshap_test.journal;drop function payshap_test.skip_credit()");
    check("Retry after failed commit",!!await post(broken.k));
    const before=await verify(await sale());await reverse(before);
    check("Reversed before accounting",await post(before.k)===null);
    const after=await verify(await sale());const original=await post(after.k);
    await reverse(after);
    check("Later reversal linked to original",await post(after.k)===null && await count(after)===1 &&
      !!await one("select from payshap_test.receipt_review() where posting=$1 and reason='reversal'",[original]));
    const race=await verify(await sale());
    const conn=await books.connect();
    try{
      await conn.query("begin");const id=await post(race.k,conn);
      const incoming=reverse(race);
      await until(()=>one("select from pg_locks where relation='payshap_test.inbox'::regclass and not granted"));
      await conn.query("commit");await incoming;
      check("Reversal concurrent with open posting",!!await one("select from payshap_test.receipt_review() where posting=$1",[id]) && await count(race)===1);
    }finally{conn.release(true)}
    console.log("PASS recovery and reversals");
    for(const [name,change,restore] of [
      ["business owner","update public.businesses set owner_id=$1 where id=$2","owner"],
      ["publisher association","update public.business_owner_profiles set referred_by_publisher_id=$1 where user_id=$2","publisher"],
      ["publisher status","update public.publisher_profiles set status=$1 where id=$2","status"]]){
      const s=await verify(await sale());
      const [bad,good,key]=restore==="owner"?[shops[1].owner,s.shop.owner,s.shop.id]:
        restore==="publisher"?[pubs[1],pubs[0],s.shop.owner]:["inactive","active",pubs[0]];
      await query(change,[bad,key]);
      check(name+" changed",await post(s.k)===null);
      await query(change,[good,key]);
      await reverse(s);
    }
    for(const [name,patch,status] of [
      ["under",{amountCents:9999}],["over",{amountCents:10001}],["partial",{amountCents:5000}],
      ["missing",{reference:undefined}],["unknown",{reference:"UNKNOWN"}],["destination",{destinationId:uuid()},422],
      ["pending",{status:"pending"}],["failed",{status:"failed"}],["approval",{type:"request",direction:"outgoing",status:"approved"}],
      ["production",{environment:"production"},422],["cancelled",{}],["competing method",{}]]){
      const s=await sale();
      if(name==="cancelled")await execute(alice,"cancel",{id:s.p.id});
      if(name==="competing method")await query("update public.storefront_orders set payment_method='card' where id=$1",[s.order]);
      await send(event(s,patch),status);
      if(name==="partial")await send(event(s,{...patch,transactionId:uuid()}));
      check(name+" blocked",!(await run()).receipts.length && await count(s)===0 &&
        !await one("select from payshap_test.confirmations where order_id=$1",[s.order]));
    }
    const contradiction=await verify(await sale());await send(event(contradiction,{status:"failed"}));
    check("Contradiction blocked",await post(contradiction.k)===null);
    const stale=await verify(await sale());await f.rotate(++version,1);
    check("Retired destination blocked",await post(stale.k)===null);
    const expired=await sale();await wait(1050);await send(event(expired));
    check("Expired attempt blocked",!(await run()).receipts.length && await count(expired)===0);
    for(const role of ["anon","authenticated","ps_backend","ps_detector","ps_books","service_role"]){
      const client=await db.connect();
      try{
        await client.query("set role "+role);
        for(const sql of ["select * from payshap_test.receipts","select * from payshap_test.contexts",
          "select * from payshap_test.journal","update payshap_test.journal set cents=1",
          "update public.storefront_orders set payment_status='paid'","update private.publisher_commissions set commission_amount=1",
          "update public.business_owner_profiles set referred_by_publisher_id=null",
          "select * from payshap_test.receipt_review()",...(role==="ps_books"?[]:["select payshap_test.book(null)"])])
          await assert.rejects(client.query(sql),{code:"42501"});
        check(role+" restricted",true);
      }finally{client.release(true)}
    }
    for(const name of ["journal","receipts","contexts"]){
      await assert.rejects(query("delete from payshap_test."+name));
      check(name+" immutable and RLS enabled",(await one("select relrowsecurity from pg_class where oid=$1::regclass",["payshap_test."+name])).relrowsecurity);
    }
    const denied=await db.connect();
    try{
      await denied.query("set role authenticated");
      for(const subject of [f.owner,f.other,shops[0].owner,shops[1].owner,
          ...(await query("select user_id from public.publisher_profiles")).rows.map(r=>r.user_id)]){
        await denied.query("select set_config('request.jwt.claim.sub',$1,false)",[subject]);
        await assert.rejects(denied.query("select * from payshap_test.receipts where order_id=$1",[dup.order]),{code:"42501"});
      }
      check("Customer, merchant and publisher identities denied private receipt reads",true);
    }finally{denied.release(true)}
    const totals=await one(`select count(*)::int as postings,sum(gross)::bigint::text as gross,
      (select sum(cents)::text from payshap_test.journal where side='debit') as debit,
      (select sum(cents)::text from payshap_test.journal where side='credit') as credit,
      (select count(*)::int from private.platform_fee_obligations) as fees,
      (select count(*)::int from private.publisher_commissions) as commissions,
      (select count(*)::int from public.storefront_orders where payment_status='paid') as paid,
      (select count(*)::int from payshap_test.inbox) as inbox,
      (select count(*)::int from payshap_test.decisions) as decisions from payshap_test.receipts`);
    check("Every receipt balanced",totals.debit===totals.credit && totals.gross===totals.debit &&
      !await one("select from payshap_test.receipts r left join payshap_test.journal j on j.posting=r.id and j.cents=r.gross group by r.id having count(j.account)<>2"));
    check("No allocations or paid orders",!totals.fees && !totals.commissions && !totals.paid);
    check("Every event retained",totals.inbox===totals.decisions);
    fs.mkdirSync("evidence/step7",{recursive:true});
    fs.writeFileSync("evidence/step7/accounting.json",JSON.stringify({database:(await one("show server_version")).server_version,
      units:"ZAR cents",scope:"Synthetic receipts only. Null means policy not approved. No allocation, final acknowledgement, payout eligibility or transfers.",samples,totals,checks},null,2)+"\n");
    console.log("PASS",checks.length,totals);
  }finally{await detectorTask.stop()}
}
accountingFixture(test).catch(e=>{console.error(e);process.exitCode=1});
