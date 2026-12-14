// Drive the real public handler with an isolated catalogue and local photo.
"use strict";
const fs=require("node:fs");
const handler=require("../../api/paystack.js");
const {store,item,photo,query,tag}=JSON.parse(fs.readFileSync(0,"utf8"));
global.fetch=async url=>{
  if (url.includes("/rest/v1/businesses?")) return Response.json([{...store,items:[item]}]);
  if (url===item.image_url) return new Response(fs.readFileSync(photo));
  throw Error("Unexpected request");
};
const res={
  headers:{},setHeader(k,v){this.headers[k]=v;},
  end(data){
    process.stdout.write(JSON.stringify({status:this.statusCode,headers:this.headers,
      body:Buffer.from(data || "").toString("base64")}));
  }
};
handler({method:"GET",headers:{"if-none-match":tag},query:{...query,operation:"product-share"}},res);
