"use strict";

const {createHash} = require("node:crypto");
const {origin:ORIGIN} = require("./origin.cjs");
const PUBLIC_STORE = "https://cypbjzbagezdelmemuhb.supabase.co";
const PUBLIC_KEY = "sb_publishable_8W8zyYtggQMWoFlnxrzoVA_BUKjQ9va"; // Same anonymous client key as the storefront.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const jump = 'location.replace(document.getElementById("product").href)';
const hash = createHash("sha256").update(jump).digest("base64");
const escape = value => String(value).replace(/[&<>"']/g, c =>
  ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);

// Coalesce identical renders only after each request has passed the public
// catalogue check. Never cache authorization or keep completed images on disk.
const pending = new Map();
let active = 0, inFlight = 0;
const waiting = [];
async function generate(key,product,bytes) {
  if (pending.has(key)) return pending.get(key);
  const task=(async()=>{
    if (active>=2) await new Promise(resolve=>waiting.push(resolve));
    else active++;
    try {
      return await require("./advertisement.cjs").render(product,bytes);
    } finally {
      if (waiting.length) waiting.shift()();
      else active--;
      pending.delete(key);
    }
  })();
  pending.set(key,task);
  return task;
}

async function readPhoto(response) {
  const limit=6*1024*1024;
  const reader=response.body.getReader(), chunks=[];
  let size=0;
  try {
    if (Number(response.headers.get("content-length"))>limit) return null;
    while (true) {
      const {done,value}=await reader.read();
      if (done) break;
      size+=value.length;
      if (size>limit) return null;
      chunks.push(value);
    }
    return Buffer.concat(chunks,size);
  } finally { await reader.cancel(); }
}

async function productImage(item, owner, signal) {
  const media = Array.isArray(item.media_urls) ? item.media_urls : [];
  const url = media.map(m=>typeof m==="string"?m:m?.url)
    .find(u=>typeof u==="string" && !/\.(mp4|webm|mov)(\?|$)/i.test(u)) || item.image_url;
  const root=PUBLIC_STORE+"/storage/v1/object/public/storenest-product-media/";
  if (typeof url!=="string" || !url.startsWith(root)) return null;
  const parts=url.slice(root.length).split("/");
  if (parts.length!==3 || !UUID.test(parts[0]) || parts[0]!==owner || parts[1]!==item.business_id ||
      !/^[a-z0-9_-]{1,200}\.(jpe?g|png)$/i.test(parts[2])) return null;
  // Only the public catalogue's validated owner/business path may be signed.
  // Leave time in the existing request budget for the legacy public copy.
  const options={signal,redirect:"error",cache:"no-store"};
  let bytes, publicUrl=url;
  const valid=data=>data && ["ffd8ff","89504e"].includes(data.toString("hex",0,3));
  if (process.env.VERCEL_ENV==="production" && process.env.R2_MEDIA_DELIVERY_ENABLED==="true") {
    const bucket="storenest-product-media", key=parts.join("/");
    try {
      const signed=require("../r2/migration.cjs").createMigrationMediaUrl(process.env,bucket,key);
      const response=await fetch(signed,{...options,signal:AbortSignal.any([signal,AbortSignal.timeout(3000)])});
      if (response.status===200) bytes=await readPhoto(response);
      else await response.body?.cancel();
      if (valid(bytes)) publicUrl=ORIGIN+"/api/r2-media-url?"+new URLSearchParams({bucket,key});
    } catch {
      signal.throwIfAborted();
      // Missing configuration, timeout or failed R2 read. Never log a signed URL.
    }
  }
  if (!valid(bytes)) {
    signal.throwIfAborted();
    const response=await fetch(url,options);
    if (response.status!==200) {
      await response.body?.cancel();
      if (response.status===404) return null;
      throw Error("Image unavailable");
    }
    bytes=await readPhoto(response);
    if (!valid(bytes)) return null;
  }
  const version=createHash("sha256").update(JSON.stringify([
    "square-v1",item.business_id,item.id,item.name,item.price,item.item_type,item.price_range_min,item.price_range_max,item.description,url
  ])).update(bytes).digest("hex")+".jpg";
  return {bytes,version,url:publicUrl};
}

module.exports = async function productShare(req,res) {
  res.setHeader("Content-Type","text/html; charset=utf-8");
  res.setHeader("Cache-Control","private, no-store");
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; script-src 'sha256-"+hash+"'");
  const send=(code,html)=>{res.statusCode=code;res.end(req.method==="HEAD"?undefined:html);};
  const missing=()=>send(404,"Product unavailable.");
  if (!["GET","HEAD"].includes(req.method)) {
    res.setHeader("Allow","GET, HEAD");
    return send(405,"Method not allowed.");
  }
  const {slug,item,art}=req.query;
  const standard=req.query.format==="standard";
  if (req.query.format!==undefined && (!standard || art!==undefined)) return missing();
  const preview=art==="preview";
  if (preview && (typeof req.query.business!=="string" || !UUID.test(req.query.business))) return missing();
  if (!preview && art!==undefined && (typeof art!=="string" || !/^[a-f0-9]{64}[.]jpg$/.test(art))) return missing();
  if (typeof slug!=="string" || !/^[a-z0-9][a-z0-9-]{0,127}$/.test(slug) ||
      typeof item!=="string" || !UUID.test(item)) return missing();
  // Bound the whole pipeline per instance, including downloads before Sharp.
  // Leave the other operations on this shared function independent.
  if (inFlight>=8) {
    res.setHeader("Retry-After","2");
    return send(503,"Product preview busy. Please try again shortly.");
  }
  inFlight++;
  try {
    const signal=AbortSignal.timeout(7500);
    const query=new URLSearchParams({
      select:"id,owner_id,slug,is_published,items:business_items!inner(id,business_id,item_type,is_available,name,price,price_range_min,price_range_max,description,image_url,media_urls)",
      slug:"eq."+slug,is_published:"eq.true","items.id":"eq."+item,
      "items.item_type":"in.(product,service)","items.is_available":"eq.true"
    });
    const response=await fetch(PUBLIC_STORE+"/rest/v1/businesses?"+query,{
      signal,redirect:"error",cache:"no-store",headers:{apikey:PUBLIC_KEY}
    });
    if (!response.ok) throw Error("Catalogue unavailable");
    const results=await response.json();
    const store=results?.[0], product=store?.items?.[0];
    if (!Array.isArray(results) || results.length!==1 || store?.slug!==slug ||
        store.is_published!==true || !UUID.test(store.id) || store.items?.length!==1 ||
        product?.id!==item || product.business_id!==store.id || !["product","service"].includes(product.item_type) ||
        product.is_available!==true || !product.name?.trim() || typeof product.price!=="number" ||
        !Number.isFinite(product.price) || product.price<0) return missing();
    if (preview && store.id!==req.query.business) return missing();
    const image=await productImage(product,store.owner_id,signal);
    if (!image || (art && !preview && art!==image.version)) return missing();
    if (art) {
      // Only reuse the dashboard's last raster after rechecking visibility and photo bytes.
      if (preview) {
        const tag='"'+image.version+'"';
        res.setHeader("ETag",tag);
        if (req.headers["if-none-match"]===tag) return send(304);
      }
      const jpeg=await generate(image.version,product,image.bytes);
      res.setHeader("Content-Type","image/jpeg");
      res.setHeader("Content-Length",String(jpeg.length));
      return send(200,jpeg);
    }
    const advert=standard ? image.url : ORIGIN+"/advert/"+slug+"/"+item+"/"+image.version;
    const canonical=ORIGIN+"/shop/"+slug+"/"+item+(standard ? "?format=standard" : "");
    // Only "item" opens the gallery. Keep ad context separate from storefront state.
    const destination=ORIGIN+"/storefront.html?"+new URLSearchParams({slug,adItem:item});
    const title=product.name.trim()+" · "+require("./listing-price.cjs")(product);
    const description=product.description?.trim() || "Shop "+product.name.trim()+" on StoreNest.";
    const fields={title,description,image:advert,
      ...(standard ? {} : {"image:width":1200,"image:height":1200}),
      "image:alt":product.name.trim(),url:canonical,type:"website",site_name:"StoreNest"};
    const tags=Object.entries(fields).map(([key,value])=>
      '<meta property="og:'+key+'" content="'+escape(value)+'">').join("\n");
    return send(200,'<!doctype html><html lang="en"><head><meta charset="utf-8">'+
      '<meta name="viewport" content="width=device-width, initial-scale=1"><title>'+escape(title)+'</title>'+
      '<link rel="canonical" href="'+escape(canonical)+'">\n'+tags+
      '</head><body><h1>'+escape(title)+'</h1><p>'+escape(description)+'</p>'+
      '<a id="product" href="'+escape(destination)+'">Shop on StoreNest</a>'+
      '<script>'+jump+'</script></body></html>');
  } catch {
    return send(503,"Unable to load this product. Please try again later.");
  } finally {
    inFlight--;
  }
};
