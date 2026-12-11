"use strict";
const {randomUUID}=require("node:crypto");
async function prepare(db){
  await db.query(`insert into auth.users(id) values ('00000000-0000-4000-8000-000000000881');
    insert into public.business_owner_profiles(user_id,full_name) values ('00000000-0000-4000-8000-000000000881','Synthetic third owner');
    insert into public.businesses(id,owner_id,name,slug,is_published) values ('00000000-0000-4000-8000-000000000882','00000000-0000-4000-8000-000000000881','Synthetic third store','bridge-load-third',true);
    insert into public.business_items(id,business_id,name,item_type,price,is_available)
    values ('aaaaaaaa-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000882','Synthetic item','product',10,true);
    update public.business_items set approval_status='approved',reviewed_at=now(),reviewed_by='00000000-0000-0000-0000-000000009101',
    is_available=true,legitimacy_passed=true,safety_passed=true where id='aaaaaaaa-0000-4000-8000-000000000003'`);
}
async function plan(db,n){
  const shops=["00000000-0000-0000-0000-000000009102","00000000-0000-4000-8000-000000000103","00000000-0000-4000-8000-000000000882"];
  const groups=shops.map((business_id,i)=>({business_id,items:[{item_id:"aaaaaaaa-0000-4000-8000-00000000000"+(i+1),quantity:1}]}));
  const rows=[],client=await db.connect();
  try {
    await client.query("begin");
    for(let i=0;i<n;i++){
      const scenario=i%10;
      if(scenario===3){const prior=rows[i-1];prior.expected="conflicting_evidence";rows.push({...prior});continue;}
      if(scenario===4){rows.push({...rows[i-1],cents:rows[i-1].cents+1,expected:"not_eligible"});continue;}
      const customer=randomUUID();
      const basket=groups.slice(0,scenario===2?3:scenario===1?2:1);
      await client.query("insert into auth.users(id) values($1)",[customer]);
      await client.query("insert into public.customer_profiles(user_id,profile_name,place) values($1,'Synthetic shopper','Fixture')",[customer]);
      await client.query("select set_config('request.jwt.claim.sub',$1,true)",[customer]);
      const result=(await client.query("select public.open_expected_eft_checkout($1,'0000000000',null) p",[JSON.stringify(basket)])).rows[0].p;
      let expected="detected_awaiting_independent_verification";
      if(scenario>=5)expected="review_required";
      if(scenario===6)await client.query("update storenest_private.expected_eft_payments set created_at=now()-interval '2 days',expires_at=now()-interval '1 day' where reference=$1",[result.reference]);
      if(scenario===7)await client.query("update storenest_private.expected_eft_payments set destination=jsonb_set(destination,'{branch_code}',to_jsonb('OTHER FIXTURE'::text)) where reference=$1",[result.reference]);
      if(scenario===8)await client.query("update storenest_private.expected_eft_payments set customer_id='00000000-0000-4000-8000-000000000101' where reference=$1",[result.reference]);
      if(scenario===9){
        const order=(await client.query(`insert into public.storefront_orders(business_id,customer_user_id,customer_name,contact_phone,payment_method,items,tracking_token)
          values($1,$2,'Synthetic shopper','0000000000','pay_on_collection',$3,gen_random_uuid()) returning id`,[shops[0],customer,JSON.stringify(basket[0].items)])).rows[0].id;
        await client.query("update public.storefront_orders set status='cancelled' where id=$1",[order]);
        await client.query("update storenest_private.eft_payment_orders set order_id=$1 where order_id=$2",[order,result.order_ids[0]]);
      }
      rows.push({reference:scenario===5?"-":result.reference,cents:result.amount_cents,expected});
    }
    await client.query("commit");
    return rows;
  } finally {await client.query("rollback");client.release();}
}
module.exports={prepare,plan};
