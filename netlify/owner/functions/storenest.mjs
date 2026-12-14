// Separate entry for the manually packaged read-only pilot. No generic API router.
import catalogue from "../../functions/storenest.mjs";
import items from "../../preview/items.json" with {type:"json"};
import share from "../../../server/facebook/product-share.cjs";
import pages from "../../../server/facebook/pages.cjs";
const business="ffb63b63-ecd0-4c34-8136-50af201c1f68";
const page="1420850784453881";
export const config={path:["/shop/:slug/:item","/advert/:slug/:item/:art","/api/facebook/pages"]};
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
const fail=status=>Response.json({error:"unavailable"},{status,headers});
async function parse(request){
  const reader=request.body?.getReader();
  if(!reader)return null;
  const bytes=new Uint8Array(1024);
  let size=0;
  for(;;){
    const {value,done}=await reader.read();
    if(done)break;
    if(size+value.length>bytes.length){await reader.cancel();return null;}
    bytes.set(value,size);size+=value.length;
  }
  return JSON.parse(new TextDecoder().decode(bytes.subarray(0,size)));
}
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
  if(url.pathname!=="/api/facebook/pages")return catalogue(request);
  if(request.method!=="POST"||url.search||request.headers.get("origin")!==url.origin)return fail(403);
  const authorization=request.headers.get("authorization");
  if(!/^Bearer [a-zA-Z0-9._~+/=-]{20,16384}$/.test(authorization||""))return fail(401);
  if(request.headers.get("content-type")!=="application/json")return fail(415);
  let body;
  try{body=await parse(request)}catch{return fail(400)}
  if(body?.businessId!==business||!["profile","list","permissions","publications"].includes(body.action)||
    Object.keys(body).some(k=>!["action","businessId"].includes(k)))return fail(403);
  if(process.env.STORENEST_SUPABASE_URL && process.env.STORENEST_SUPABASE_URL!=="https://cypbjzbagezdelmemuhb.supabase.co")return fail(503);
  try{
    const res={setHeader(){},status(s){this.code=s;return this},json(value){
      if(body.action==="publications" && value.eligible===false)return fail(403);
      return Response.json(value,{status:this.code,headers});
    }};
    return await pages({method:"POST",headers:{authorization,"content-type":"application/json"},body},res,page);
  }catch{return fail(502)}
}
