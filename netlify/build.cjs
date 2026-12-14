"use strict";
const fs = require("node:fs");
const {origin} = require("../server/facebook/origin.cjs");
if (!process.env.STORENEST_PUBLIC_ORIGIN ||
    (process.env.NETLIFY && (process.env.CONTEXT !== "production" || process.env.URL !== origin)))
  throw Error("Build requires the explicitly configured primary StoreNest origin");

// The public site is always read-only. No environment switch enables owner routes.
const out = process.argv[2] === "--test-output"
  ? fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(),"sn-public-")) + "/"
  : "netlify-public/";
if (out === "netlify-public/") {
  fs.rmSync(out, {recursive:true, force:true});
  fs.mkdirSync(out);
}
fs.mkdirSync(out+"icons");
for (const icon of ["icon-192.png","icon-512.png","icon-maskable.svg","icon.svg"])
  fs.copyFileSync("icons/"+icon,out+"icons/"+icon);
for (const file of ["theme.css","theme.js"]) fs.copyFileSync(file,out+file);
for (const file of ["index.html","catalog.css","sw.js"])
  fs.copyFileSync("netlify/preview/"+file,out+file);
fs.copyFileSync(out+"index.html",out+"storefront.html");
const ids = require("./preview/items.json");
if (new Set(ids).size !== 7 || ids.some(id=>!/^[a-f0-9-]{36}$/.test(id)))
  throw Error("Invalid pilot list");
fs.writeFileSync(out+"catalog.js","const ids="+JSON.stringify(ids).replaceAll(",",", ")+";\n"+
  fs.readFileSync("netlify/preview/catalog.js","utf8"));
console.log(out);
