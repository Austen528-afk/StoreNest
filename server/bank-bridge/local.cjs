"use strict";
const http=require("node:http");
const {createReceiver}=require("./receiver.cjs");
function localServer(options) {
  const receive=createReceiver(options);
  const server=http.createServer({headersTimeout:5000,requestTimeout:8000,maxHeaderSize:4096,
    connectionsCheckingInterval:1000},receive);
  server.maxHeadersCount=0; // Enforce header count explicitly after the parser enforces its byte limit.
  server.maxConnections=32;
  server.setTimeout(8000,socket=>socket.destroy());
  server.on("close",()=>receive.close());
  return server;
}
if(require.main===module) localServer().listen(54334,"127.0.0.1");
module.exports={localServer};
