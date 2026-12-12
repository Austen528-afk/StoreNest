"use strict";
const assert=require("node:assert/strict");
const {randomUUID:uuid}=require("node:crypto");
const fixtures=require("./fixtures.cjs");
require("./cluster.cjs")(async (db,backend)=>{
  const {one,query,execute,alice,bob,owner,other,item,dest,rotate,versionSql,order,open,read,cancel}=await fixtures(db,backend);
  const row=await order(), p=await open(row);
  console.log("Synthetic record",await one("select * from payshap_test.attempts where id=$1",[p.id]));
  assert.equal(p.amountCents,"24950");
  assert.equal(p.status,"pending");
  assert.equal(p.currency,"ZAR");
  assert.equal(Date.parse(p.expiresAt)-Date.parse(p.createdAt),900000);
  assert.deepEqual(await read(p),p);
  assert.deepEqual(await open(row),p);
  const alias={...row,request:uuid()};
  assert.deepEqual(await open(alias),p);
  for(const data of [{...row,version:"1"},{...row,order:uuid()},{...row,amountCents:"1"},
    await order({method:"card"}),await order({method:"pay_on_collection"}),await order({paid:"paid"}),
    await order({status:"cancelled"}),await order({subtotal:"1.00"}),await order({items:[]}),
    await order({items:[{item_id:item,quantity:1,extra:"unsupported"}]})]) await assert.rejects(open(data));
  const second=uuid(),foreign=uuid();
  await query("insert into public.businesses values($1,$2,'Other')",[second,other]);
  await query("insert into public.business_items(id,business_id,name,price) values($1,$2,'Other',124.75)",[foreign,second]);
  await assert.rejects(open(await order({items:[{item_id:item,quantity:1},{item_id:foreign,quantity:1}]})),/invalid price/);
  for(const actor of [undefined,{},bob]) {
    for(const action of ["create","read","cancel"])
      await assert.rejects(execute(actor,action,action==="create"?row:{id:p.id}));
  }
  for(const action of ["paid","matched","extend","verified"]) await assert.rejects(execute(alice,action,{id:p.id}));
  assert.deepEqual(await read(p),p);
  console.log("PASS ownership, pricing, eligibility, one business, idempotency");
  async function transaction(fn) {
    const c=await db.connect();
    try {await c.query("begin");await fn(c)} finally {await c.query("rollback");c.release()}
  }
  for(const role of ["anon","authenticated","service_role","ps_backend","ps_operator"]) {
    const forbidden=["select * from payshap_test.creation_keys","select * from payshap_test.attempts","select * from payshap_test.history",
      "update payshap_test.destinations set approved=false","update payshap_test.attempts set status='paid'",
      "update payshap_test.attempts set amount_cents=1","update payshap_test.attempts set reference='X'",
      "update payshap_test.attempts set expires_at=now()","delete from payshap_test.attempts",
      "update public.storefront_orders set payment_status='paid'"];
    if(role!=="ps_backend") forbidden.push("select payshap_test.inspect_attempt(gen_random_uuid(),true)",
      "select payshap_test.open_attempt(gen_random_uuid(),1,gen_random_uuid())");
    if(role!=="ps_operator") forbidden.push("select payshap_test.expire_due()");
    for(const sql of forbidden) await transaction(async c=>{
      await c.query("set local role "+role);
      await assert.rejects(c.query(sql),{code:"42501"});
    });
  }
  assert.equal((await one("select count(*) from pg_class where relnamespace='payshap_test'::regnamespace and relkind='r' and relrowsecurity")).count,"4");
  assert.equal((await one("select count(*) from pg_proc where pronamespace='payshap_test'::regnamespace and proconfig is null")).count,"0");
  console.log("PASS grants, RLS, fixed paths and restricted operations");
  const fresh=await order();
  const insert=`insert into payshap_test.attempts(order_id,owner_id,order_version,reference,amount_cents,currency,environment,destination_id,destination_version,created_at,updated_at,expires_at)
    values($1,$2,1,$3,$4,$5,$6,$7,1,now(),now(),now()+interval '1 minute')`;
  const args=[fresh.order,owner,"ABCDEF0123456789",1,"ZAR","test",dest];
  for(const [index,value,code] of [[0,row.order,"23505"],[0,uuid(),"23503"],[1,uuid(),"23503"],[2,p.reference,"23505"],
    [2,"wrong","23514"],[3,0,"23514"],[3,-1,"23514"],[3,null,"23502"],[4,"USD","23514"],[5,"live","23514"],[6,uuid(),"23503"]]){
    const a=[...args];a[index]=value;
    await assert.rejects(query(insert,a),{code});
  }
  for(const change of ["amount_cents=1","reference='1234567890123456'","expires_at=now()","status='paid'","status='matched'"])
    await assert.rejects(query("update payshap_test.attempts set "+change+" where id=$1",[p.id]),/immutable/);
  await transaction(async c=>{
    await c.query("select set_config('request.jwt.claim.sub',$1,true)",[owner]);
    // Force one duplicate inside a rolled-back transaction, then return real entropy.
    await c.query(`alter function extensions.gen_random_bytes(integer) rename to real_random;
      create temporary sequence tries;
      create function extensions.gen_random_bytes(integer) returns bytea language sql as $$
      select case when nextval('pg_temp.tries')=1 then decode('${p.reference}00','hex')
        else extensions.real_random($1) end $$`);
    const attempt=(await c.query("select payshap_test.open_attempt($1,$2,$3) as a",[fresh.order,fresh.version,fresh.request])).rows[0].a;
    assert.notEqual(attempt.reference,p.reference);
    assert.equal((await c.query("select last_value from tries")).rows[0].last_value,"2");
  });
  assert.equal((await one("select count(*) from payshap_test.attempts")).count,"1");
  assert.equal((await one("select count(*) from payshap_test.history")).count,"1");
  console.log("PASS constraints, forced reference collision retry and atomic rollback");
  const race=await order();
  const parallel=await Promise.all(Array.from({length:24},()=>open({...race,request:uuid()})));
  assert.equal(new Set(parallel.map(x=>x.id)).size,1);
  const batch=await Promise.all(Array.from({length:64},async()=>open(await order())));
  assert.equal(new Set(batch.map(x=>x.reference)).size,64);
  for(const a of batch) assert.match(a.reference,/^[A-F0-9]{16}$/);
  console.log("PASS 24 competing requests, 64 parallel independent orders");
  const cancelled=await cancel(p);
  assert.equal(cancelled.status,"cancelled");
  assert.deepEqual(await cancel(p),cancelled);
  assert.deepEqual(await open(row),cancelled);
  await assert.rejects(query("update payshap_test.attempts set status='pending' where id=$1",[p.id]),/immutable/);
  const replacement=await open({...row,request:uuid()});
  assert.notEqual(replacement.reference,p.reference);
  assert.deepEqual(await open(alias),cancelled);
  assert.deepEqual(await read(replacement),replacement);
  await assert.rejects(open({...fresh,request:row.request}),/request conflict/);
  await query("update public.storefront_orders set payment_method='card' where id=$1",[row.order]);
  assert.equal((await read(replacement)).status,"cancelled");
  await query("update public.storefront_orders set subtotal=125 where id=$1",[race.order]);
  assert.equal((await read(parallel[0])).status,"failed");
  await assert.rejects(open(race),/ineligible/);
  await query("update public.business_items set price=125 where id=$1",[item]);
  assert.equal((await read(batch[0])).status,"failed");
  await assert.rejects(open(await order()),/stale pricing/);
  await query("update public.business_items set price=124.75 where id=$1",[item]);
  const current=await order(),original=await open(current);
  await assert.rejects(query("update payshap_test.destinations set ttl_seconds=1"),/destination version/);
  await query("update payshap_test.destinations set approved=false where approved");
  await assert.rejects(open(current));
  assert.equal((await read(original)).status,"failed");
  assert.equal((await one("select destination_version from payshap_test.attempts where id=$1",[original.id])).destination_version,1);
  for(const length of [13,21]) await assert.rejects(rotate(2,1,length),{code:"23514"});
  await rotate(2,1,20);
  const short={...current,request:uuid()},soon=await open(short),sweep=await open(await order());
  assert.equal(soon.reference.length,20);
  await query("select pg_sleep(1.05)");
  assert.equal((await read(soon)).status,"expired");
  assert.equal((await open(short)).status,"expired");
  assert.equal((await cancel(soon)).status,"expired");
  await assert.rejects(query("update payshap_test.attempts set status='pending' where id=$1",[soon.id]),/immutable/);
  await transaction(async c=>{
    await c.query("set local role ps_operator");
    assert.equal((await c.query("select payshap_test.expire_due() as n")).rows[0].n,"1");
  });
  await query("select payshap_test.expire_due()");
  assert.equal((await read(sweep)).status,"expired");
  assert.notEqual((await open({...short,request:uuid()})).reference,soon.reference);
  for(const table of ["private.publisher_commissions","private.platform_fee_obligations"])
    assert.equal((await one("select count(*) from "+table)).count,"0");
  console.log("PASS terminal states, rotation, pricing changes, expiry, no allocations");
}).catch(e=>{console.error(e);process.exitCode=1});
