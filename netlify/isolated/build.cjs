"use strict";
const fs = require("node:fs");
const {origin, redirect} = require("../../server/facebook/origin.cjs");
if (!process.env.STORENEST_PUBLIC_ORIGIN ||
    (process.env.NETLIFY && (process.env.CONTEXT !== "production" || process.env.URL !== origin)))
  throw Error("Build requires the explicitly configured primary StoreNest origin");

// Isolated browser harness only. Never write to a publish directory.
if (process.env.NODE_ENV !== "test" || process.argv[2] !== "--test-output")
  throw Error("Local tests only");
const out=fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(),"sn-static-"))+"/";
for (const dir of ["assets","icons"]) fs.cpSync(dir,out+dir,{recursive:true});
fs.mkdirSync(out+"payments");
const files = fs.readdirSync(".").filter(name => /^[a-z0-9-]+\.(html|css|js|webmanifest)$/.test(name)
  && !["hq-messaging-preview.html","r2-preview-test.html"].includes(name));
files.push("payments/paystack-checkout-flow.js","payments/paystack-owner-capture.js");
for (const file of files) {
  let body = fs.readFileSync(file,"utf8");
  if (["business-owner.html","facebook-oauth.js","r2-media-display.js"].includes(file))
    body = body.replaceAll("storenest-eight.vercel.app", new URL(origin).hostname);
  if (file === "facebook-api-config.js")
    body = body.replace("? row.oauth_redirect_url :", "? "+JSON.stringify(redirect)+" :");
  fs.writeFileSync(out+file,body);
}
console.log(out);
