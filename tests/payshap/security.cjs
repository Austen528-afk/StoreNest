"use strict";
// Real signed HTTP, Chromium checkout, disposable PostgreSQL and isolated consumer.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const {randomUUID:uuid}=require("node:crypto");
const {setTimeout:wait}=require("node:timers/promises");
const {chromium}=require("playwright");
const {setup,local,button}=require("../browser-payshap-checkout.cjs");
const {handoffFixture}=require("./simulator.cjs");
const fixtures=require("./fixtures.cjs");
const {startDetector}=require("../../server/payshap/detector-test.cjs");
const {startHandoff}=require("../../server/payshap/handoff-test.cjs");
const isolated=require("../../server/payshap/environment-test.cjs");
const output="evidence/step8",checks=[],flows=[];
const decimal=n=>Math.floor(n/100)+"."+String(n%100).padStart(2,"0");
function check(name,value){assert.ok(value,name);checks.push(name)}
async function until(fn){
  for(let i=0;i<500;i++){const x=await fn();if(x)return x;await wait(12)}
  throw Error("timeout "+fn);
}
async function run(db,backend,detector,provider,books,consumer){
  fs.mkdirSync(output,{recursive:true});
  const f=await fixtures(db,backend),{one,query,execute,alice,bob}=f;
  const stores=[f.store,uuid()];
  await query("insert into public.business_owner_profiles values($1,'Synthetic A',null),($2,'Synthetic B',null)",[f.other,f.owner]);
  await query("insert into public.businesses values($1,$2,'Second')",[stores[1],f.owner]);
  const schemas="('payshap_test'::regnamespace,'accounting_stub'::regnamespace)";
  const audit=await one(`select count(*)::int tables,bool_and(relrowsecurity) rls,
    bool_and(not has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      and not has_table_privilege('anon',oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) denied
    from pg_class where relkind='r' and relnamespace in ${schemas}`);
  const functions=await one(`select count(*)::int functions,bool_and(coalesce(proconfig @> array['search_path=""'],false)) fixed,
    bool_and(not has_function_privilege('anon',oid,'execute') and not has_function_privilege('authenticated',oid,'execute')
      and not has_function_privilege('service_role',oid,'execute')) denied
    from pg_proc where pronamespace in ${schemas}`);
  check("All private tables RLS enabled and client privileges denied",audit.tables>=15 && audit.rls && audit.denied);
  check("Fixed search paths and no anonymous, client or service execution",functions.functions>20 && functions.fixed && functions.denied);
  check("All constraints validated",!await one(`select from pg_constraint where connamespace in ${schemas} and not convalidated`));
  check("Non-privileged fixture logins",!await one("select from pg_roles where (rolname like 'ps_%' or rolname like 'sn_%') and (rolsuper or rolbypassrls or rolcreatedb or rolcreaterole)"));
  for(const env of [{NODE_ENV:"production"},{VERCEL:""},{VERCEL_ENV:"preview"},{AWS_LAMBDA_FUNCTION_NAME:"test"},
    {DATABASE_URL:"invalid"},{SUPABASE_URL:"invalid"},{PGHOST:"remote"},{PAYSHAP_LIVE:"1"}])
    check("Fail closed "+Object.keys(env)[0],!isolated({NODE_ENV:"test",...env}));
  const browser=await chromium.launch({headless:true});
  const worker=await startDetector(detector,{enabled:true,interval:12,workers:24});
  let pump;
  async function sale(cents=24950,index=0,ui=false){
    const id=uuid(),actor=index?bob:alice,shop=stores[index],customer=index?f.other:f.owner;
    await query("insert into public.business_items(id,business_id,name,price) values($1,$2,'Canvas tote',$3)",[id,shop,decimal(cents)]);
    const input=await one("insert into public.storefront_orders(business_id,customer_user_id,payment_method,payment_status,items,subtotal) values($1,$2,'payshap','unpaid',$3,$4) returning id as \"order\","+f.versionSql,
      [shop,customer,JSON.stringify([{item_id:id,quantity:1}]),decimal(cents)]);
    input.request=uuid();
    const s={input,actor,cents,shop,customer,tx:uuid()};
    if(!ui)s.p=await execute(actor,"create",input);
    return s;
  }
  function event(s,patch={}){
    const now=new Date().toISOString();
    return {schemaVersion:1,environment:"test",provider:"fixture-a",eventId:uuid(),transactionId:s.tx,
      type:"credit",direction:"incoming",status:"confirmed",reference:s.p.reference,amountCents:s.cents,
      currency:"ZAR",destinationId:f.dest,destinationVersion:1,occurredAt:now,providerAt:now,...patch};
  }
  const decision=r=>until(()=>one("select reason,review from payshap_test.decisions where receipt_id=$1",[r]));
  async function send(e){
    const [r]=await provider.deliver(e);assert.equal(r.status,200);return decision(r.receipt);
  }
  const status=s=>one(`select a.status,o.payment_status,c.id as confirmation,r.id as posting,i.receipt as delivered,
    i.amount_cents,i.transaction_id,i.business_id,ack.outcome,ack.acknowledgement,
    (select count(*) from payshap_test.journal j where j.posting=r.id and j.cents=a.amount_cents)::int legs
    from payshap_test.attempts a join public.storefront_orders o on o.id=a.order_id
    left join payshap_test.confirmations c on c.attempt_id=a.id
    left join payshap_test.receipts r on r.confirmation=c.id
    left join accounting_stub.incoming i on i.receipt=r.id
    left join accounting_stub.acknowledgements ack on ack.receipt=i.receipt
    where a.id=$1 and o.id=$2 and o.customer_user_id=$3`,[s.p.id,s.input.order,s.customer]);
  async function checkout(cents,index,shots=false){
    const s=await sale(cents,index,true);
    const {page,errors}=await setup(browser,index?390:1440,index?900:1080,local);
    const kind=index?"mobile":"desktop";
    try{
      await page.evaluate(price=>{
        const item=cart.get("one");item.quantity=1;item.unitPrice=price;renderCheckoutSummary();
      },decimal(cents));
      await page.exposeFunction("storeNestTestAttempt",async(action,id)=>{
        if(action==="create")return s.p=await execute(s.actor,"create",s.input);
        if(action!=="read" || id!==s.p.id)throw Error("denied");
        return execute(s.actor,action,{id});
      });
      await page.click(button);
      const dialog=page.locator("dialog.sn-payshap");
      await dialog.locator('[data-state="pending"]').waitFor();
      assert.equal(await dialog.locator(".ps-total strong").innerText(),"R"+decimal(cents));
      assert((await dialog.innerText()).includes(s.p.reference));
      assert.match(await dialog.locator("dt:has-text('Receiving destination') + dd").innerText(),/Cannot receive funds/);
      if(shots)await page.screenshot({path:output+"/PayShap-"+kind+"-pending.png"});
      if(cents===10)await wait(600);
      const e=event(s);
      if(cents===100){
        const trace=await provider.unavailable(e,false);
        assert.equal(trace[0].status,"offline");assert.equal(trace.at(-1).status,200);
        assert.equal((await decision(trace.at(-1).receipt)).reason,"matched");
      }else assert.equal((await send(e)).reason,"matched");
      await dialog.locator('[data-state="verified"]').waitFor();
      const a=await until(async()=>{const row=await status(s);return row.acknowledgement&&row});
      assert.equal(a.business_id,s.shop);assert.equal(a.transaction_id,s.tx);
      assert.equal(Number(a.amount_cents),cents);assert.equal(a.legs,2);
      assert.equal(a.outcome,"received_in_suspense");assert.equal(a.payment_status,"unpaid");
      assert.equal(a.status,"matched");assert.deepEqual(errors,[]);
      if(shots)await page.screenshot({path:output+"/PayShap-"+kind+"-verified.png"});
      flows.push({kind,cents,reference:s.p.reference,order:s.input.order,transaction:s.tx,ack:a.acknowledgement});
      check(kind+" verified and acknowledged "+cents,true);
      return {s,e,a};
    }finally{await page.close()}
  }
  try{
    pump=await startHandoff(books,consumer,{enabled:true,interval:20});
    const [first,second]=await Promise.all([checkout(24950,0,true),checkout(24950,1,true)]);
    check("Equal amounts distinct customers, businesses and references",first.s.p.reference!==second.s.p.reference &&
      first.s.shop!==second.s.shop && first.s.customer!==second.s.customer);
    for(const [i,n] of [1,10,100,1000,10000,100000,1000000].entries())await checkout(n,i%2);
    await pump.stop();
    await provider.restart();
    await send(first.e);
    pump=await startHandoff(books,consumer,{enabled:true,interval:20});
    await until(()=>pump.stats.passes>=2);
    check("Restart retry retains original acknowledgement",(await status(first.s)).acknowledgement===first.a.acknowledgement);
    await pump.stop();
    const test=await sale();
    for(const field of ["amountCents","reference","destinationId","owner","verification","acknowledgement","paid"]){
      await assert.rejects(execute(alice,"create",{...test.input,[field]:"changed"}),/invalid request/);
      check("Server rejects browser override of "+field,true);
    }
    await assert.rejects(execute(bob,"read",{id:test.p.id}));
    await assert.rejects(execute(bob,"create",test.input));
    check("Customer isolation",true);
    const nonce=uuid(),bad=event(test,{amountCents:24949});
    const [invalid]=await provider.deliver(bad,{mode:"invalid"});
    check("Forged delivery rejected",invalid.status===401);
    const [valid]=await provider.deliver(bad,{nonce});
    check("One cent short enters review",(await decision(valid.receipt)).reason==="underpayment_or_partial" && !(await status(test)).confirmation);
    await provider.restart();
    check("Reused nonce after restart",(await provider.deliver(bad,{nonce}))[0].status===409);
    const stage=["verification","receipt","dispatch","ack"];
    for(const type of ["reversal","correction"])for(let i=-1;i<=3;i++){
      const s=await sale(),credit=event(s);
      const change=event(s,{type,direction:type==="reversal"?"outgoing":"incoming",status:type==="reversal"?"reversed":"corrected"});
      if(i<0){
        await send(change);await send(credit);
        check(type+" before verification",!(await status(s)).confirmation);continue;
      }
      assert.equal((await send(credit)).reason,"matched");
      const {confirmation}=await status(s);
      const apply=async(client,fn,id)=>(await client.query("select "+fn+"($1) id",[id])).rows[0].id;
      const r=i>=1?await apply(books,"payshap_test.book",confirmation):null;
      if(i>=2)assert.equal(await apply(books,"payshap_test.dispatch",r),r);
      const ack=i===3?await apply(consumer,"accounting_stub.accept",r):null;
      const d=await send(change);assert(d.review);
      const current=await status(s);
      check(type+" after "+stage[i],!await apply(books,"payshap_test.book",confirmation) &&
        (!r || (!await apply(books,"payshap_test.dispatch",r) && !await apply(consumer,"accounting_stub.accept",r))) &&
        current.acknowledgement===ack && current.payment_status==="unpaid" &&
        (await execute(alice,"read",{id:s.p.id})).verification==="review");
    }
    for(const ack of [false,true]){
      const s=await sale();await send(event(s));
      const {confirmation}=await status(s);
      const receipt=(await books.query("select payshap_test.book($1) id",[confirmation])).rows[0].id;
      if(ack)await books.query("select payshap_test.dispatch($1)",[receipt]);
      const client=await (ack?consumer:books).connect();
      try{
        await client.query("begin");
        const result=await client.query(ack?"select accounting_stub.accept($1) id":"select payshap_test.dispatch($1) id",[receipt]);
        assert(result.rows[0].id);
        const incoming=send(event(s,{type:"reversal",direction:"outgoing",status:"reversed"}));
        await until(()=>one("select from pg_locks where relation='payshap_test.inbox'::regclass and not granted"));
        await client.query("commit");await incoming;
        const row=await status(s);
        check("Reversal during "+(ack?"acknowledgement":"handoff"),Boolean(row.acknowledgement)===ack &&
          !!await one("select from payshap_test.receipt_review() where posting=$1",[receipt]) &&
          !(await consumer.query("select accounting_stub.accept($1) id",[receipt])).rows[0].id);
      }finally{client.release(true)}
    }
    const totals=await one(`select (select count(*)::int from payshap_test.inbox) inbox,
      (select count(*)::int from payshap_test.decisions) decisions,
      (select count(*)::int from public.storefront_orders where payment_status='paid') paid,
      (select count(*)::int from private.publisher_commissions) commissions,
      (select count(*)::int from private.platform_fee_obligations) fees,
      sum(cents) filter(where side='debit')::int debit,sum(cents) filter(where side='credit')::int credit from payshap_test.journal`);
    check("Conservation and isolation",totals.inbox===totals.decisions && !totals.paid && !totals.fees && !totals.commissions && totals.debit===totals.credit);
    const report={database:(await one("show server_version")).server_version,audit,functions,totals,flows,checks};
    fs.writeFileSync(output+"/security.json",JSON.stringify(report,null,2)+"\n");
    console.log("PASS",checks.length,audit,functions,totals);
  }finally{if(pump)await pump.stop();await worker.stop();await browser.close()}
}
handoffFixture(run).catch(e=>{console.error(e);process.exitCode=1});
