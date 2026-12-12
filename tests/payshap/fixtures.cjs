"use strict";
const {randomUUID:uuid} = require("node:crypto");
const expected = require("../../server/payshap/expected-test.cjs");
module.exports = async (db,backend) => {
  const query = (sql,args) => db.query(sql,args);
  const one = async (sql,args) => (await query(sql,args)).rows[0];
  const owner=uuid(), other=uuid(), store=uuid(), item=uuid(), dest=uuid();
  const alice={},bob={};
  const sessions=new Map([[alice,owner],[bob,other]]);
  const execute=expected(backend,s=>sessions.get(s));
  await query("insert into auth.users values($1),($2)",[owner,other]);
  await query("insert into public.businesses values($1,$2,'Test shop')",[store,other]);
  await query("insert into public.business_items(id,business_id,name,price) values($1,$2,'Canvas tote',124.75)",[item,store]);
  async function rotate(version,ttl=900,length=16) {
    await query("update payshap_test.destinations set approved=false where approved");
    await query("insert into payshap_test.destinations(id,version,token,approved,ttl_seconds,reference_length) values($1,$2,'DEMO_LOCAL',true,$3,$4)",[dest,version,ttl,length]);
  }
  await rotate(1);
  const versionSql="(extract(epoch from updated_at)*1000000)::bigint::text as version";
  async function order({customer=owner,method="payshap",paid="unpaid",status="new",items=[{item_id:item,quantity:2}],subtotal="249.50"}={}) {
    const row=await one(`insert into public.storefront_orders(business_id,customer_user_id,payment_method,payment_status,status,items,subtotal)
      values($1,$2,$3,$4,$5,$6,$7) returning id as "order",${versionSql}`,
      [store,customer,method,paid,status,JSON.stringify(items),subtotal]);
    return {...row,request:uuid()};
  }
  const open = data=>execute(alice,"create",data);
  const read = ({id})=>execute(alice,"read",{id});
  const cancel = ({id})=>execute(alice,"cancel",{id});
  return {one,query,execute,alice,bob,owner,other,store,item,dest,rotate,versionSql,order,open,read,cancel};
};
