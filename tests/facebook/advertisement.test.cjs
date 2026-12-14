"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {fixture,version,config,business,owner,image}=require("./share-fixture.cjs");
const sharp=require("sharp");
const {render}=require("../../server/facebook/advertisement.cjs");
let jpeg,png;
test.before(async()=>{
  const photo=sharp({create:{width:480,height:640,channels:3,background:"orange"}});
  jpeg=await photo.jpeg().toBuffer();
  png=await photo.resize(430,420).png().toBuffer();
});

test("concurrent image reads share work, validate access and return one complete raster",async t=>{
  const f=fixture(t);
  f.bytes=jpeg;
  const art=version(await f.request());
  const renderer=t.mock.method(require("../../server/facebook/advertisement.cjs"),"render");
  const responses=await Promise.all(Array.from({length:7},()=>f.request("GET",{art})));
  assert.equal(f.calls.length,16);
  assert.equal(renderer.mock.callCount(),1);
  for (const r of responses) {
    assert.equal(r.statusCode,200);
    assert.equal(r.headers["Content-Type"],"image/jpeg");
    assert.match(r.headers["Cache-Control"],/no-store/);
    assert.deepEqual(r.html,responses[0].html);
  }
  const m=await sharp(responses[0].html).metadata();
  assert.deepEqual([m.format,m.width,m.height],["jpeg",1200,1200]);
  assert.equal(m.exif,undefined);
  assert.ok(config.rewrites.some(r=>r.source==="/advert/:slug/:item/:art" && r.destination.endsWith("&art=:art")));
});

test("old advertisements disappear after any catalogue or same-URL photo change",async t=>{
  const f=fixture(t);
  f.bytes=jpeg;
  let art=version(await f.request());
  for (const change of [()=>f.product.price++,()=>f.product.description="Updated",
    ()=>f.product.name="New name",()=>f.bytes=png,()=>f.product.media_urls=[image.replace("photo","new")]]) {
    change();
    assert.equal((await f.request("GET",{art})).statusCode,404);
    art=version(await f.request());
  }
  f.product.is_available=false;
  assert.equal((await f.request("GET",{art})).statusCode,404);
  f.product.is_available=true;
  f.product.business_id=owner;
  assert.equal((await f.request("GET",{art})).statusCode,404);
  f.product.business_id=business;
  f.store.is_published=false;
  assert.equal((await f.request("GET",{art})).statusCode,404);
  f.rows=[];
  assert.equal((await f.request("GET",{art})).statusCode,404);
});

test("reject spoofed formats, oversized streams, pixel bombs and invalid versions",async t=>{
  const f=fixture(t);
  f.bytes=jpeg;
  for (const art of ["",["bad"],"../photo.jpg"]) assert.equal((await f.request("GET",{art})).statusCode,404);
  assert.equal(f.calls.length,0);
  for (const bytes of [Buffer.from("<svg></svg>"),Buffer.alloc(6291457),jpeg.subarray(0,45),
    await sharp({create:{width:8300,height:2,channels:3,background:"red"}}).png().toBuffer()]) {
    f.bytes=bytes;
    await assert.rejects(render(f.product,bytes));
    const r=await f.request();
    if (r.statusCode===200) assert.notEqual((await f.request("GET",{art:version(r)})).statusCode,200);
    else assert.equal(r.statusCode,404);
  }
});

test("long unbroken text, malicious SVG and missing descriptions in both layouts",async t=>{
  const {product}=fixture(t);
  product.name="W".repeat(2000);
  product.description='<image href="file:///etc/passwd"/>'.repeat(100);
  for (const h of [630,1200]) {
    const result=await render(product,png,h);
    assert.equal((await sharp(result).metadata()).height,h);
  }
  product.description="";
  const fallback=await render(product,png);
  product.description="View product details on StoreNest.";
  assert.deepEqual(fallback,await render(product,png));
});

test("dashboard and shopping link use identical artwork and revalidate before reuse",async t=>{
  const f=fixture(t);
  f.bytes=jpeg;
  const query={business,art:"preview"};
  const art=version(await f.request());
  const publishedImage=await f.request("GET",{art});
  const result=await f.request("GET",query);
  assert.equal(result.statusCode,200);
  assert.deepEqual(result.html,publishedImage.html);
  assert.equal(result.headers.ETag,'"'+art+'"');
  const headers={"if-none-match":result.headers.ETag};
  const renderer=t.mock.method(require("../../server/facebook/advertisement.cjs"),"render");
  const cached=await f.request("GET",query,headers);
  assert.equal(cached.statusCode,304);
  assert.equal(cached.html,undefined);
  assert.equal(renderer.mock.callCount(),0);
  for (const change of [()=>f.product.price++,()=>f.product.description="new",()=>f.bytes=png]) {
    change();
    const fresh=await f.request("GET",query,headers);
    assert.equal(fresh.statusCode,200);
    assert.notDeepEqual(fresh.html,result.html);
    assert.notEqual(fresh.headers.ETag,headers["if-none-match"]);
    headers["if-none-match"]=fresh.headers.ETag;
  }
});

test("cached preview cannot bypass business, ownership or availability checks",async t=>{
  const f=fixture(t);
  f.bytes=jpeg;
  const query={art:"preview",business};
  const headers={"if-none-match":(await f.request("GET",query)).headers.ETag};
  const before=f.calls.length;
  for (const id of [undefined,owner,"bad",[business]]) {
    assert.equal((await f.request("GET",{...query,business:id},headers)).statusCode,404);
  }
  assert.equal(f.calls.length,before+1);
  f.product.is_available=false;
  assert.equal((await f.request("GET",query,headers)).statusCode,404);
  f.product.is_available=true;
  f.store.is_published=false;
  assert.equal((await f.request("GET",query,headers)).statusCode,404);
  f.store.is_published=true;
  f.product.business_id=owner;
  assert.equal((await f.request("GET",query,headers)).statusCode,404);
  f.rows=[];
  assert.equal((await f.request("GET",query,headers)).statusCode,404);
});

test("bound public reads before photo buffering and release slots after upstream failures",{timeout:5000},async t=>{
  const f=fixture(t);
  f.bytes=jpeg;
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  let reads=0;
  global.fetch.mock.mockImplementation(async()=>{
    reads++;
    await gate;
    throw Error("upstream failure");
  });
  const requests=Array.from({length:8},()=>f.request());
  try {
    const busy=await f.request();
    assert.equal(reads,8);
    assert.equal(busy.statusCode,503);
    assert.equal(busy.headers["Retry-After"],"2");
  } finally {
    release();
    await Promise.all(requests);
  }
  global.fetch.mock.mockImplementation(async(url,opts)=>{
    assert.equal(opts.redirect,"error");
    return url.includes("/rest/v1/") ? Response.json(f.rows) : new Response(jpeg);
  });
  assert.equal((await f.request()).statusCode,200);
});
