"use strict";

const {createHash} = require("node:crypto");
const ORIGIN = "https://storenest-eight.vercel.app";
const PUBLIC_STORE = "https://cypbjzbagezdelmemuhb.supabase.co";
const PUBLIC_KEY = "sb_publishable_8W8zyYtggQMWoFlnxrzoVA_BUKjQ9va"; // Same anonymous client key as the storefront.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const jump = 'location.replace(document.getElementById("product").href)';
const hash = createHash("sha256").update(jump).digest("base64");
const escape = value => String(value).replace(/[&<>"']/g, c =>
  ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);

// Read only the image header. Never download an unbounded file or use a
// caller-provided host, redirect, cookie or privileged catalogue credential.
async function prefix(response, limit) {
  const reader = response.body.getReader();
  const buffer = Buffer.alloc(limit);
  let size = 0;
  try {
    while (size < limit) {
      const {done,value} = await reader.read();
      if (done) break;
      const bytes = value.subarray(0,limit-size);
      buffer.set(bytes,size);
      size += bytes.length;
    }
    return buffer.subarray(0,size);
  } finally { await reader.cancel(); }
}

function dimensions(b) {
  if (b.length >= 24 && b.toString("hex",0,8)==="89504e470d0a1a0a" && b.toString("ascii",12,16)==="IHDR")
    return [b.readUInt32BE(16),b.readUInt32BE(20)];
  if (b.length >= 4 && b.readUInt16BE(0)===0xffd8) {
    for (let pos=2; pos+9<=b.length && b[pos]===0xff;) {
      const marker=b[pos+1], length=b.readUInt16BE(pos+2);
      if (length<2 || marker===0xda || marker===0xd9) break;
      if ([0xc0,0xc1,0xc2].includes(marker) && length>=7)
        return [b.readUInt16BE(pos+7),b.readUInt16BE(pos+5)];
      pos+=length+2;
    }
  }
  return [];
}

// Step 3 can supply a separate public derivative and its measured dimensions here.
async function productImage(item, signal) {
  const media = Array.isArray(item.media_urls) ? item.media_urls : [];
  const url = media.map(m=>typeof m==="string"?m:m?.url)
    .find(u=>typeof u==="string" && !/\.(mp4|webm|mov)(\?|$)/i.test(u)) || item.image_url;
  const root=PUBLIC_STORE+"/storage/v1/object/public/storenest-product-media/";
  if (typeof url!=="string" || !url.startsWith(root)) return null;
  const parts=url.slice(root.length).split("/");
  if (parts.length!==3 || !UUID.test(parts[0]) || parts[1]!==item.business_id ||
      !/^[a-z0-9_-]{1,200}\.(jpe?g|png)$/i.test(parts[2])) return null;
  const limit=65536;
  const response=await fetch(url,{signal,redirect:"error",headers:{Range:"bytes=0-"+(limit-1)}});
  if (response.status===404) return null;
  if (![200,206].includes(response.status)) throw Error("Image unavailable");
  const [width,height]=dimensions(await prefix(response,limit));
  if (!width || !height || width>65535 || height>65535) return null;
  return {url,width,height};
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
  const {slug,item}=req.query;
  if (typeof slug!=="string" || !/^[a-z0-9][a-z0-9-]{0,127}$/.test(slug) ||
      typeof item!=="string" || !UUID.test(item)) return missing();
  try {
    const signal=AbortSignal.timeout(7500);
    const query=new URLSearchParams({
      select:"id,slug,is_published,items:business_items!inner(id,business_id,item_type,is_available,name,price,description,image_url,media_urls)",
      slug:"eq."+slug,is_published:"eq.true","items.id":"eq."+item,
      "items.item_type":"eq.product","items.is_available":"eq.true"
    });
    const response=await fetch(PUBLIC_STORE+"/rest/v1/businesses?"+query,{
      signal,redirect:"error",cache:"no-store",headers:{apikey:PUBLIC_KEY}
    });
    if (!response.ok) throw Error("Catalogue unavailable");
    const results=await response.json();
    const store=results?.[0], product=store?.items?.[0];
    if (!Array.isArray(results) || results.length!==1 || store?.slug!==slug ||
        store.is_published!==true || !UUID.test(store.id) || store.items?.length!==1 ||
        product?.id!==item || product.business_id!==store.id || product.item_type!=="product" ||
        product.is_available!==true || !product.name?.trim() || typeof product.price!=="number" ||
        !Number.isFinite(product.price) || product.price<0) return missing();
    const image=await productImage(product,signal);
    if (!image) return missing();
    const canonical=ORIGIN+"/shop/"+slug+"/"+item;
    const destination=ORIGIN+"/storefront.html?"+new URLSearchParams({slug,item});
    const title=product.name.trim()+" · R"+product.price.toFixed(2);
    const description=product.description?.trim() || "Shop "+product.name.trim()+" on StoreNest.";
    const fields={title,description,image:image.url,"image:width":image.width,"image:height":image.height,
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
  }
};
