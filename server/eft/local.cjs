"use strict";
const http=require("node:http");
const {createReceiver}=require("./receiver.cjs");

// Local development entry point. The hosted route uses the same receiver.
function localServer() {
  const receive=createReceiver();
  return http.createServer({requestTimeout:10000,headersTimeout:10000},(req,res)=>{
    if(req.url!=="/api/eft/webhook"){res.writeHead(404).end();return;}
    res.status=code=>{res.statusCode=code;return res;};
    res.json=value=>{res.setHeader("Content-Type","application/json");res.end(JSON.stringify(value));};
    receive(req,res).catch(()=>{if(!res.headersSent)res.writeHead(500);res.end();});
  });
}
if(require.main===module) localServer().listen(54332,"127.0.0.1");
