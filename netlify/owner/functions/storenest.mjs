// Separate entry for the manually packaged read-only pilot. No generic API router.
import catalogue from "../../functions/storenest.mjs";
import items from "../../preview/items.json" with {type:"json"};
import share from "../../../server/facebook/product-share.cjs";
const business="ffb63b63-ecd0-4c34-8136-50af201c1f68";
export const config={path:["/shop/:slug/:item","/advert/:slug/:item/:art"]};
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
const fail=status=>Response.json({error:"unavailable"},{status,headers});
export default async function handler(request){
  const url=new URL(request.url);
  if(url.origin!==process.env.STORENEST_PUBLIC_ORIGIN)return fail(404);
  const match=/^\/advert\/dinos\/([a-f0-9-]+)\/preview$/.exec(url.pathname);
  if(match && items.includes(match[1]) && request.method==="GET" && url.search==="?business="+business){
    const h=new Headers(headers);
    let response;
    await share({method:"GET",query:{art:"preview",item:match[1],slug:"dinos",business},
      headers:{"if-none-match":request.headers.get("if-none-match")}},
      {setHeader(k,v){h.set(k,v)},end(data){response=new Response(this.statusCode===304?null:data,{status:this.statusCode,headers:h})}});
    return response;
  }
  return catalogue(request);
}
