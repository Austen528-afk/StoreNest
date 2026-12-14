// Increment this cache version whenever an app shell resource changes.
const CACHE_NAME="storenest-shell-readonly-v2";
const SHELL=["/theme.css","/theme.js","/catalog.css","/catalog.js","/icons/icon-192.png"];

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
 event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith("storenest-shell-readonly-")&&key!==CACHE_NAME).map(key=>caches.delete(key)))).then(()=>self.clients.claim()));
});

self.addEventListener("fetch",event=>{
 const request=event.request;
 const url=new URL(request.url);
 if(request.method!=="GET" || request.mode==="navigate" || url.origin!==self.location.origin ||
    url.search || !SHELL.includes(url.pathname) || request.headers.has("authorization"))return;
 cacheFirst(event,request,request);
});
