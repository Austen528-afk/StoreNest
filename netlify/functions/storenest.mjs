import site from "../../server/facebook/origin.cjs";
import share from "../../server/facebook/product-share.cjs";
export const config = {path:["/shop/:slug/:item", "/advert/:slug/:item/:art"]};
import list from "../preview/items.json" with {type:"json"};
const items=new Set(list);
function resolve(url) {
  const m=/^\/(shop|advert)\/dinos\/([0-9a-f-]+)(?:\/([0-9a-f]{64}\.jpg))?$/.exec(url.pathname);
  if(!m || !items.has(m[2]) || (m[1]==="advert")!==Boolean(m[3])) return;
  return {slug:"dinos",item:m[2],art:m[3],format:url.searchParams.get("format") ?? undefined};
}
export default async function storenest(request) {
  const url = new URL(request.url);
  const route = resolve(url);
  const headers = new Headers({"cache-control":"no-store","x-content-type-options":"nosniff"});
  if (!["GET","HEAD"].includes(request.method) || !process.env.STORENEST_PUBLIC_ORIGIN || url.origin !== site.origin || !route)
    return new Response(null,{status:404,headers});

  // The public bundle contains no owner or payment router and forwards no cookies.
  let body;
  const res = {
    statusCode:200,
    setHeader(key,value) { headers.set(key,value); },
    end(value) { body=value; }
  };
  try {
    await share({method:request.method,query:route,headers:{}},res);
    return new Response(request.method==="HEAD" ? null : body,{status:res.statusCode,headers});
  } catch {
    return new Response(null,{status:500,headers:{"cache-control":"no-store"}});
  }
}
