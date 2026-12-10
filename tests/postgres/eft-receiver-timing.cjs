"use strict";
// Preloaded only in the ephemeral local receiver. Correlate the start of each
// successfully created HTTP event with its audit row; duplicates have HTTP 200.
const {subscribe}=require("node:diagnostics_channel");
const {appendFileSync}=require("node:fs");
subscribe("http.server.request.start",({request,response})=>{
  const arrival=performance.timeOrigin+performance.now();
  response.once("finish",()=>{
    if(response.statusCode===201)
      appendFileSync(process.env.EFT_TEST_TIMES,JSON.stringify([request.headers["x-eft-signature"],arrival,performance.timeOrigin+performance.now()])+"\n");
  });
});
