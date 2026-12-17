"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {fixture,version,config,business,owner,item,image,png}=require("./share-fixture.cjs");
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
  const tags={title:"King Kota · R25.00",description:"Chips &amp; bacon",image:"https://storenest-eight.vercel.app/advert/dinos/"+item+"/"+version(r),
    "image:width":"1200","image:height":"1200",type:"website",site_name:"StoreNest",
    url:"https://storenest-eight.vercel.app/shop/dinos/"+item};
  for (const [k,v] of Object.entries(tags))
    assert.ok(r.html.includes('<meta property="og:'+k+'" content="'+v+'">'),k);
  assert.ok(r.html.includes('href="https://storenest-eight.vercel.app/storefront.html?slug=dinos&amp;adItem='+item+'"'));
  assert.doesNotMatch(r.html,/fake|attacker|sb_publishable/);
  assert.equal(f.calls.length,2);
  const [catalogue,photo]=f.calls;
  assert.deepEqual(Object.keys(catalogue.opts.headers),["apikey"]);
  assert.match(catalogue.opts.headers.apikey,/^sb_publishable_/);
  const q=new URL(catalogue.url).searchParams;
  assert.equal(q.get("items.item_type"),"in.(product,service)");
  for (const [k,v] of Object.entries({slug:"dinos",is_published:"true","items.id":item,
    "items.is_available":"true"})) assert.equal(q.get(k),"eq."+v);
  assert.equal(photo.url,image);
  assert.equal(photo.opts.headers,undefined);
  assert.ok(f.calls.every(c=>c.opts.redirect==="error" && !c.opts.method));
  const head=await f.request("HEAD");
  assert.equal(head.statusCode,200);
  assert.equal(head.html,undefined);
});

test("both ad cards keep the advertised item on its own storefront without a gallery link",async t=>{
  const f=fixture(t);
  for (const slug of ["dinos","second-shop"]) {
    const id=slug==="dinos"?business:business.replace(/^1/,"4");
    const product=slug==="dinos"?item:item.replace(/^3/,"5");
    Object.assign(f.store,{slug,id});
    Object.assign(f.product,{business_id:id,id:product,media_urls:[image.replace(business,id)]});
    for (const format of [undefined,"standard"]) {
      const {html,statusCode}=await f.request("GET",{slug,item:product,format,adItem:owner});
      assert.equal(statusCode,200);
      const url=new URL(html.match(/id="product" href="([^"]+)"/)[1].replaceAll("&amp;","&"));
      assert.equal(url.pathname,"/storefront.html");
      assert.deepEqual([...url.searchParams],[["slug",slug],["adItem",product]]);
      assert.ok(html.includes('/shop/'+slug+'/'+product+(format?'?format=standard':'')+'"'));
      if (format) {
        assert.ok(html.includes('property="og:image" content="'+f.product.media_urls[0]+'"'));
        assert.doesNotMatch(html,/og:image:width|\/advert\//);
      } else assert.ok(html.includes('/advert/'+slug+'/'+product+'/'));
      assert.equal((await f.request("GET",{slug,item:owner,format})).statusCode,404);
    }
  }
});

test("PNG, object media, escaped quotes, markup and blank descriptions",async t=>{
  const f=fixture(t);
  f.product.media_urls=[{url:image.replace("jpg","png")}];
  f.product.description='"><script>alert(1)</script>&';
  f.product.name="A&B </title>";
  f.bytes=png;
  const {html}=await f.request();
  assert.match(html,/og:image:width" content="1200"/);
  assert.match(html,/og:image:height" content="1200"/);
  assert.match(f.calls[1].url,/photo.png/);
  assert.match(version({html}),/^[a-f0-9]{64}[.]jpg$/);
  assert.match(html,/&quot;&gt;&lt;script&gt;/);
  assert.match(html,/A&amp;B &lt;\/title&gt;/);
  assert.equal(html.match(/<script>/g).length,1);
  f.product.description=" ";
  assert.match((await f.request()).html,/Shop A&amp;B &lt;\/title&gt; on StoreNest\./);
});

test("invalid paths and write methods fail before any request",async t=>{
  const f=fixture(t);
  for (const q of [{format:"other"},{format:["standard"]},{format:"standard",art:"preview",business},{slug:"../dinos"},{slug:["dinos"]},{item:"x"},{item:[item]},{item:item+"&select=*"}])
    assert.equal((await f.request("GET",q)).statusCode,404);
  for(const method of ["POST","PUT","DELETE"]) assert.equal((await f.request(method)).statusCode,405);
  assert.equal(f.calls.length,0);
});

for (const [name,change] of Object.entries({
  deleted:f=>f.rows=[],
  private:f=>f.store.is_published=false,
  unavailable:f=>f.product.is_available=false,
  unknown:f=>f.product.item_type="unknown",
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

test("service cards use their own store and respect range and quote pricing",async t=>{
  const f=fixture(t),slug="second-shop";
  f.store.slug=slug;
  Object.assign(f.product,{item_type:"service",name:"Braids",price:80});
  for(const format of ["standard",undefined]){
    const r=await f.request("GET",{slug,format});
    assert.equal(r.statusCode,200);
    assert.ok(r.html.includes("Braids · R80.00"));
    assert.ok(r.html.includes("slug=second-shop&amp;adItem="+item));
  }
  Object.assign(f.product,{price_range_min:80,price_range_max:150});
  assert.ok((await f.request("GET",{slug})).html.includes("R80.00 – R150.00"));
  Object.assign(f.product,{price:0,price_range_min:null,price_range_max:null});
  assert.ok((await f.request("GET",{slug})).html.includes("Request a quote"));
});

test("R2-only service cards verify ownership and never expose signed credentials",async t=>{
  const f=fixture(t);
  f.product.item_type="service";
  const env={VERCEL_ENV:"production",R2_MEDIA_DELIVERY_ENABLED:"true",R2_ACCOUNT_ID:"a".repeat(32),
    R2_ACCESS_KEY_ID:"test-access",R2_SECRET_ACCESS_KEY:"test-secret",R2_BUCKET_NAME:"storenest-media"};
  for (const [key,value] of Object.entries(env)) {
    const old=process.env[key];
    t.after(()=>{if(old===undefined) delete process.env[key]; else process.env[key]=old});
    process.env[key]=value;
  }
  let reads=0;
  global.fetch.mock.mockImplementation(async(url,options)=>{
    if (url.includes("/rest/v1/")) return Response.json(f.rows);
    if (url===image) return new Response(null,{status:400});
    assert.equal(options.redirect,"error");
    assert.equal(new URL(url).pathname,"/storenest-media/r2-supabase-migration/storenest-product-media/"+owner+"/"+business+"/photo.jpg");
    reads++;
    return new Response(f.bytes);
  });
  for(const format of ["standard",undefined]) {
    const r=await f.request("GET",{format});
    assert.equal(r.statusCode,200);
    assert.ok(r.html.includes(format?"/api/r2-media-url?bucket=storenest-product-media":"/advert/dinos/"));
    assert.doesNotMatch(r.html,/X-Amz|test-access|test-secret|cloudflarestorage/);
  }
  f.store.owner_id=business;
  assert.equal((await f.request()).statusCode,404);
  assert.equal(reads,2);
});
