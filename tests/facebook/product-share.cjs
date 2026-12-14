"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const handler=require("../../api/paystack.js");
const config=require("../../vercel.json");
const business="10000000-0000-4000-8000-000000000001";
const owner="20000000-0000-4000-8000-000000000001";
const item="30000000-0000-4000-8000-000000000001";
const image="https://cypbjzbagezdelmemuhb.supabase.co/storage/v1/object/public/storenest-product-media/"+owner+"/"+business+"/photo.jpg";
const jpeg=Buffer.from("ffd8ffe000040000ffc0000b08028001e001011100","hex");
const png=Buffer.from("89504e470d0a1a0a0000000d49484452000001ae000001a4","hex");

function fixture(t) {
  const product={id:item,business_id:business,name:"King Kota",item_type:"product",price:25,
    description:"Chips & bacon",is_available:true,image_url:image,media_urls:[image]};
  const store={id:business,slug:"dinos",is_published:true,items:[product]};
  const f={rows:[store],product,store,calls:[],bytes:jpeg};
  t.mock.method(global,"fetch",async(url,opts)=>{
    f.calls.push({url,opts});
    if (url.includes("/rest/v1/")) return Response.json(f.rows);
    return new Response(f.bytes,{status:206});
  });
  f.request=async(method="GET",query={})=>{
    const res={headers:{},setHeader(k,v){this.headers[k]=v},end(html){this.html=html}};
    await handler({method,headers:{host:"attacker.invalid",authorization:"Bearer fake",cookie:"session=fake"},
      query:{operation:"product-share",slug:"dinos",item,...query}},res);
    return res;
  };
  return f;
}
test("shopping rewrite and deployment hold share an existing entry point",()=>{
  const route=config.rewrites.find(r=>r.source==="/shop/:slug/:item");
  assert.equal(route.destination,"/api/paystack?operation=product-share&slug=:slug&item=:item");
  assert.equal(config.git.deploymentEnabled["feat/facebook-product-shopping-links"],false);
});

test("anonymous crawler receives exact HTML, scoped public read and no credentials on photo",async t=>{
  const f=fixture(t),r=await f.request();
  assert.equal(r.statusCode,200);
  assert.match(r.headers["Cache-Control"],/no-store/);
  assert.match(r.headers["Content-Type"],/text\/html/);
  const tags={title:"King Kota · R25.00",description:"Chips &amp; bacon",image,
    "image:width":"480","image:height":"640",type:"website",site_name:"StoreNest",
    url:"https://storenest-eight.vercel.app/shop/dinos/"+item};
  for (const [k,v] of Object.entries(tags))
    assert.ok(r.html.includes('<meta property="og:'+k+'" content="'+v+'">'),k);
  assert.ok(r.html.includes('href="https://storenest-eight.vercel.app/storefront.html?slug=dinos&amp;item='+item+'"'));
  assert.doesNotMatch(r.html,/fake|attacker|sb_publishable/);
  assert.equal(f.calls.length,2);
  const [catalogue,photo]=f.calls;
  assert.deepEqual(Object.keys(catalogue.opts.headers),["apikey"]);
  assert.match(catalogue.opts.headers.apikey,/^sb_publishable_/);
  const q=new URL(catalogue.url).searchParams;
  for (const [k,v] of Object.entries({slug:"dinos",is_published:"true","items.id":item,
    "items.item_type":"product","items.is_available":"true"})) assert.equal(q.get(k),"eq."+v);
  assert.equal(photo.url,image);
  assert.deepEqual(photo.opts.headers,{Range:"bytes=0-65535"});
  assert.ok(f.calls.every(c=>c.opts.redirect==="error" && !c.opts.method));
  const head=await f.request("HEAD");
  assert.equal(head.statusCode,200);
  assert.equal(head.html,undefined);
});

test("PNG, object media, escaped quotes, markup and blank descriptions",async t=>{
  const f=fixture(t);
  f.product.media_urls=[{url:image.replace("jpg","png")}];
  f.product.description='"><script>alert(1)</script>&';
  f.product.name="A&B </title>";
  f.bytes=png;
  const {html}=await f.request();
  assert.match(html,/og:image:width" content="430"/);
  assert.match(html,/og:image:height" content="420"/);
  assert.match(html,/photo.png/);
  assert.match(html,/&quot;&gt;&lt;script&gt;/);
  assert.match(html,/A&amp;B &lt;\/title&gt;/);
  assert.equal(html.match(/<script>/g).length,1);
  f.product.description=" ";
  assert.match((await f.request()).html,/Shop A&amp;B &lt;\/title&gt; on StoreNest\./);
});

test("invalid paths and write methods fail before any request",async t=>{
  const f=fixture(t);
  for (const q of [{slug:"../dinos"},{slug:["dinos"]},{item:"x"},{item:[item]},{item:item+"&select=*"}])
    assert.equal((await f.request("GET",q)).statusCode,404);
  for(const method of ["POST","PUT","DELETE"]) assert.equal((await f.request(method)).statusCode,405);
  assert.equal(f.calls.length,0);
});

for (const [name,change] of Object.entries({
  deleted:f=>f.rows=[],
  private:f=>f.store.is_published=false,
  unavailable:f=>f.product.is_available=false,
  service:f=>f.product.item_type="service",
  wrongSlug:f=>f.store.slug="another",
  wrongBusiness:f=>f.product.business_id=owner,
  wrongId:f=>f.product.id=owner,
  privateMedia:f=>f.product.media_urls=["r2-private://secret"],
  foreignPhoto:f=>f.product.media_urls=[image.replace(business,owner)],
  traversal:f=>f.product.media_urls=[image.replace("photo","../photo")],
  external:f=>f.product.media_urls=["https://attacker.invalid/photo.jpg"],
  missingPrice:f=>f.product.price=null
})) test("no metadata or photo request for "+name,async t=>{
  const f=fixture(t);
  change(f);
  const r=await f.request();
  assert.equal(r.statusCode,404);
  assert.equal(r.html,"Product unavailable.");
  assert.equal(f.calls.length,1);
});
test("corrupt images and upstream errors do not leak product data",async t=>{
  const f=fixture(t);
  f.bytes=Buffer.from("not a photograph");
  assert.equal((await f.request()).statusCode,404);
  global.fetch.mock.mockImplementation(()=>{throw Error("internal credentials")});
  const r=await f.request();
  assert.equal(r.statusCode,503);
  assert.doesNotMatch(r.html,/credentials|King Kota|og:/);
});
