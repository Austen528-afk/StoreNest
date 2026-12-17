"use strict";
const handler=require("../../api/paystack.js");
const config=require("../../vercel.json");
const business="10000000-0000-4000-8000-000000000001";
const owner="20000000-0000-4000-8000-000000000001";
const item="30000000-0000-4000-8000-000000000001";
const image="https://cypbjzbagezdelmemuhb.supabase.co/storage/v1/object/public/storenest-product-media/"+owner+"/"+business+"/photo.jpg";
const jpeg=Buffer.from("ffd8ffe000040000ffc0000b08028001e001011100","hex");
const png=Buffer.from("89504e470d0a1a0a0000000d49484452000001ae000001a4","hex");

const version=r=>r.html.match(/property="og:image" content="[^"]+\/([a-f0-9]{64}\.jpg)"/)[1];

function fixture(t) {
  const product={id:item,business_id:business,name:"King Kota",item_type:"product",price:25,
    description:"Chips & bacon",is_available:true,image_url:image,media_urls:[image]};
  const store={id:business,owner_id:owner,slug:"dinos",is_published:true,items:[product]};
  const f={rows:[store],product,store,calls:[],bytes:jpeg};
  t.mock.method(global,"fetch",async(url,opts)=>{
    f.calls.push({url,opts});
    if (url.includes("/rest/v1/")) return Response.json(f.rows);
    return new Response(f.bytes,{status:200});
  });
  f.request=async(method="GET",query={},headers={})=>{
    const res={headers:{},setHeader(k,v){this.headers[k]=v},end(html){this.html=html}};
    await handler({method,headers:{host:"attacker.invalid",authorization:"Bearer fake",cookie:"session=fake",...headers},
      query:{operation:"product-share",slug:"dinos",item,...query}},res);
    return res;
  };
  return f;
}
module.exports={fixture,version,config,business,owner,item,image,png};
