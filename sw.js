// Increment this cache version whenever an app shell resource changes.
const CACHE_NAME="storenest-shell-v112";
const SHELL=["/","/theme.css","/theme.js","/categories.js","/shop-status.js","/customer-auth.js","/marketplace-activity.js","/r2-media-display.js","/publisher-referral.js","/chat-launcher.js","/manifest.webmanifest","/icons/icon-192.png","/icons/icon-512.png"];

// These routes serve static app documents. Query parameters configure the page in
// the browser and are deliberately omitted from the cache key. Keep API routes,
// server-rendered pages, and pages containing private response data out of this set.
const CACHEABLE_DOCUMENTS=new Set(["/","/index.html","/storefront.html","/basket.html","/customer-account.html","/business-owner.html","/publisher.html"]);
const STATIC_ASSET=/\.(?:css|js|mjs|svg|png|jpe?g|webp|avif|gif|ico|woff2?|ttf|otf|webmanifest)$/i;

function isApiPath(pathname){
 return pathname==="/api"||pathname.startsWith("/api/");
}

function cacheableResponse(response){
 if(!response||!response.ok||response.redirected||response.type==="opaque"||response.type==="opaqueredirect")return false;
 const cacheControl=response.headers?.get("cache-control")||"";
 const pragma=response.headers?.get("pragma")||"";
 const vary=response.headers?.get("vary")||"";
 if(/(?:^|,)\s*(?:private|no-store|no-cache)\b/i.test(cacheControl)||/no-cache/i.test(pragma))return false;
 if(vary.trim()==="*"||/(?:^|,)\s*(?:authorization|cookie)\s*(?:,|$)/i.test(vary))return false;
 if(response.headers?.has("set-cookie"))return false;
 return true;
}

function cacheFirst(event,request,cacheKey){
 event.respondWith((async()=>{
  const cache=await caches.open(CACHE_NAME);
  const cached=await cache.match(cacheKey);
  if(cached)return cached;
  const response=await fetch(request);
  if(cacheableResponse(response))await cache.put(cacheKey,response.clone());
  return response;
 })());
}

// Keep checkout payment options current across desktop and mobile browsers.
// Fall back to the cached version only if the network is unavailable.
function networkFirst(event,request,cacheKey){
 event.respondWith((async()=>{
  const cache=await caches.open(CACHE_NAME);
  try{
   const response=await fetch(request);
   if(cacheableResponse(response))await cache.put(cacheKey,response.clone());
   return response;
  }catch(error){
   const cached=await cache.match(cacheKey);
   if(cached)return cached;
   throw error;
  }
 })());
}

self.addEventListener("install",event=>{
 event.waitUntil((async()=>{
  const cache=await caches.open(CACHE_NAME);
  try{
   await Promise.all(SHELL.map(async path=>{
    const url=new URL(path,self.location.origin);
    const response=await fetch(new Request(url.href,{cache:"reload"}));
    if(!cacheableResponse(response))throw new Error("Unsafe or unsuccessful app-shell response: "+path);
    if(response.url&&new URL(response.url).origin!==self.location.origin)throw new Error("Cross-origin app-shell response: "+path);
    await cache.put(url.href,response.clone());
   }));
  }catch(error){
   await caches.delete(CACHE_NAME);
   throw error;
  }
 })());
});

self.addEventListener("activate",event=>{
 event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith("storenest-shell-")&&key!==CACHE_NAME).map(key=>caches.delete(key)))).then(()=>self.clients.claim()));
});

self.addEventListener("notificationclick",event=>{
 const notification=event.notification,data=notification.data||{};
 if(data.type!=="storenest-message"||!data.conversationId)return;
 notification.close();
 event.waitUntil((async()=>{
  const mode=data.mode==="owner"?"owner":"customer";
  const path=mode==="owner"?"/business-owner.html":"/";
  const destination=new URL(path,self.location.origin);
  destination.searchParams.set("storenestMessageMode",mode);
  destination.searchParams.set("storenestMessageConversation",data.conversationId);
  const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
  const target=windows.find(client=>{
   const clientUrl=new URL(client.url);
   return mode==="owner"?clientUrl.pathname==="/business-owner.html":clientUrl.pathname==="/"||clientUrl.pathname==="/index.html";
  });
  if(target){
   await target.focus();
   target.postMessage({type:"storenest:open-message",mode:mode,conversationId:data.conversationId});
   return;
  }
  await self.clients.openWindow(destination.href);
 })());
});

self.addEventListener("fetch",event=>{
 const request=event.request;
 if(request.method!=="GET")return;
 const url=new URL(request.url);
 if(url.origin!==self.location.origin||isApiPath(url.pathname)||request.headers?.has("authorization"))return;

 if(request.mode==="navigate"){
  if(!CACHEABLE_DOCUMENTS.has(url.pathname))return;
  // Every listed document is a static HTML shell; query values are page state,
  // never cached data. Requests with the same pathname reuse the same shell.
  const cacheKey=new URL(url.pathname,self.location.origin).href;
  if(url.pathname==="/storefront.html")networkFirst(event,request,cacheKey);
  else if(url.pathname==="/business-owner.html")networkFirst(event,request,cacheKey);
  else cacheFirst(event,request,cacheKey);
  return;
 }

 if(url.pathname==="/payment-selection.js"||url.pathname==="/payment-selection.css")networkFirst(event,request,request);
 else if(["/facebook-products.js","/facebook-products.css","/facebook-pages.js","/facebook-oauth.js","/facebook-api-config.js"].includes(url.pathname))networkFirst(event,request,request);
 else if(STATIC_ASSET.test(url.pathname))cacheFirst(event,request,request);
});
