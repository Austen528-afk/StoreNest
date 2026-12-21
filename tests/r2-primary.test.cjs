'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const media = require('../api/r2-media-url.js');
const { fixture, version, owner, business, image } = require('./facebook/share-fixture.cjs');
const bucket = 'storenest-product-media';
const key = owner+'/'+business+'/photo.jpg';
const r2 = 'https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/storenest-media/r2-supabase-migration/';
function enable(t) {
  const env = { VERCEL_ENV:'production', R2_MEDIA_DELIVERY_ENABLED:'true', R2_MEDIA_DELIVERY_DEFAULT:'true',
    R2_ACCOUNT_ID:'a'.repeat(32), R2_ACCESS_KEY_ID:'test-access', R2_SECRET_ACCESS_KEY:'test-secret',
    R2_BUCKET_NAME:'storenest-media' };
  for (const [k,v] of Object.entries(env)) {
    const old = process.env[k];
    t.after(()=>{ if (old===undefined) delete process.env[k]; else process.env[k]=old; });
    process.env[k]=v;
  }
}
async function request(params={bucket,key,auto:'1'},method='GET') {
  const res={headers:{},setHeader(k,v){this.headers[k]=v},status(code){this.code=code;return this},
    end(){},json(data){this.body=data}};
  await media({method,url:'/api/r2-media-url?'+new URLSearchParams(params)},res);
  return res;
}
test('product, logo and video redirects probe only R2 and use method-specific signatures',async t=>{
  enable(t);
  const seen=[];
  t.mock.method(global,'fetch',async(url,opts)=>{
    seen.push({url,opts});
    return new Response(null,{status:200});
  });
  for (const [b,k] of [[bucket,key],['storenest-brand-media',key.replace('jpg','png')],[bucket,key.replace('jpg','mp4')]]) {
    const result=await request({bucket:b,key:k,auto:'1'});
    assert.equal(result.code,307);
    const {url,opts}=seen.at(-1);
    assert.equal(opts.method,'HEAD');
    assert.equal(opts.redirect,'error');
    assert.ok(url.startsWith(r2+b+'/'+k+'?'));
    assert.ok(result.headers.Location.startsWith(r2+b+'/'+k+'?'));
    assert.notEqual(result.headers.Location,url);
    const head=await request({bucket:b,key:k},'HEAD');
    assert.equal(head.headers.Location,seen.at(-1).url);
  }
  assert.equal(seen.length,6);
});
for (const failure of [404,403,503,'network','empty']) test('redirect uses fixed public fallback on '+failure,async t=>{
  enable(t);
  const mock=t.mock.method(global,'fetch',async()=>{
    if(failure==='network')throw Error('offline');
    if(failure==='empty')return new Response(null,{headers:{'content-length':'0'}});
    return new Response(null,{status:failure});
  });
  const r=await request();
  assert.equal(r.code,307);
  assert.equal(r.headers.Location,image);
  assert.equal(r.headers['Cache-Control'],'no-store');
  assert.equal(mock.mock.callCount(),1);
});
test('no signing or external reads for invalid or disabled media',async t=>{
  enable(t);
  const mock=t.mock.method(global,'fetch',async()=>{throw Error()});
  for(const params of [{bucket:'private',key},{bucket,key:key+'/../image.png'},{bucket,key:'https://invalid.test/a.jpg'},
    {bucket,key:key+'.html'},{bucket,key,other:'1'}]) {
    const res=await request(params);
    assert.ok([400,415].includes(res.code));
    assert.equal(res.headers.Location,undefined);
  }
  process.env.R2_MEDIA_DELIVERY_DEFAULT='false';
  assert.equal((await request()).headers.Location,image);
  process.env.R2_MEDIA_DELIVERY_ENABLED='false';
  assert.equal((await request({bucket,key})).code,404);
  assert.equal(mock.mock.callCount(),0);
});
test('Facebook Standard, Premium, raster, and owner preview make zero Supabase Storage requests on R2 success',async t=>{
  enable(t);
  const f=fixture(t);
  f.bytes=await sharp({create:{width:600,height:600,channels:3,background:'blue'}}).jpeg().toBuffer();
  const standard=await f.request('GET',{format:'standard'});
  assert.match(standard.html,/og:image" content="https:[^"]+\/api\/r2-media-url\?/);
  assert.doesNotMatch(standard.html,/X-Amz|test-access|test-secret|supabase/);
  const card=await f.request();
  for(const query of [{art:version(card)},{art:'preview',business}]) {
    const res=await f.request('GET',query);
    assert.equal(res.statusCode,200);
    assert.equal((await sharp(res.html).metadata()).width,1200);
  }
  const reads=f.calls.filter(c=>!c.url.includes('/rest/v1/'));
  assert.equal(reads.length,4);
  for(const {url,opts} of reads) {
    assert.ok(url.startsWith(r2+bucket+'/'+key+'?'));
    assert.equal(opts.headers,undefined);
    assert.equal(opts.redirect,'error');
  }
});
for(const failure of ['missing','network','invalid','timeout','error']) test('Facebook one fallback on '+failure,async t=>{
  enable(t);
  const f=fixture(t),calls=[];
  global.fetch.mock.mockImplementation(async url=>{
    if(url.includes('/rest/v1/'))return Response.json(f.rows);
    calls.push(url);
    if(url===image)return new Response(f.bytes);
    if(failure==='network')throw Error('offline');
    if(failure==='timeout')throw new DOMException('Timeout','TimeoutError');
    if(failure==='invalid')return new Response('broken');
    return new Response(null,{status:failure==='missing'?404:500});
  });
  const res=await f.request('GET',{format:'standard'});
  assert.equal(res.statusCode,200);
  assert.ok(res.html.includes(image));
  assert.equal(calls.length,2);
  assert.ok(calls[0].startsWith(r2+bucket+'/'+key+'?'));
  assert.equal(calls[1],image);
  f.store.owner_id=business;
  assert.equal((await f.request()).statusCode,404);
  assert.equal(calls.length,2);
});
test('Facebook fails closed if neither provider has the file',async t=>{
  enable(t);
  const f=fixture(t);
  global.fetch.mock.mockImplementation(async url=>url.includes('/rest/v1/') ?
    Response.json(f.rows) : new Response(null,{status:404}));
  const res=await f.request();
  assert.equal(res.statusCode,404);
  assert.doesNotMatch(res.html,/King Kota|X-Amz|supabase|test-access/);
  assert.equal(global.fetch.mock.callCount(),3);
});
test('missing R2 configuration uses only the original validated public copy',async t=>{
  enable(t);
  delete process.env.R2_SECRET_ACCESS_KEY;
  const f=fixture(t);
  assert.equal((await request()).headers.Location,image);
  const res=await f.request('GET',{format:'standard'});
  assert.equal(res.statusCode,200);
  assert.equal(f.calls.length,2);
  assert.equal(f.calls[1].url,image);
});
test('Netlify adapter preserves the R2 redirect and no-store fallback',async t=>{
  enable(t);
  const old=process.env.STORENEST_PUBLIC_ORIGIN;
  t.after(()=>{ if(old===undefined) delete process.env.STORENEST_PUBLIC_ORIGIN; else process.env.STORENEST_PUBLIC_ORIGIN=old; });
  process.env.STORENEST_PUBLIC_ORIGIN=require('../server/facebook/origin.cjs').origin;
  const {default:route}=await import('../netlify/app/router.mjs');
  let status=200;
  t.mock.method(global,'fetch',async()=>new Response(null,{status}));
  const get=()=>route(new Request(process.env.STORENEST_PUBLIC_ORIGIN+'/api/r2-media-url?'+new URLSearchParams({bucket,key,auto:'1'})));
  const success=await get();
  assert.equal(success.status,307);
  assert.ok(success.headers.get('location').startsWith(r2));
  status=404;
  const fallback=await get();
  assert.equal(fallback.headers.get('location'),image);
  assert.equal(fallback.headers.get('cache-control'),'no-store');
});
