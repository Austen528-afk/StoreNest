"use strict";
const fs = require("node:fs");
const {origin, redirect} = require("../../server/facebook/origin.cjs");
if (!process.env.STORENEST_PUBLIC_ORIGIN ||
    (process.env.NETLIFY && (process.env.CONTEXT !== "production" || process.env.URL !== origin)))
  throw Error("Build requires the explicitly configured primary StoreNest origin");

const test = process.argv[2] === "--test-output" && process.env.NODE_ENV === "test";
if (!test && (process.env.STORENEST_RELEASE !== "main" || process.env.BRANCH !== "main" ||
    process.env.CONTEXT !== "production" || process.env.URL !== origin))
  throw Error("Full application release is on hold");
const out = test ? fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(),"sn-static-"))+"/" : "netlify-public/";
if (!test) {
  fs.rmSync(out,{recursive:true,force:true});
  fs.mkdirSync(out);
}
for (const dir of ["assets","icons"]) fs.cpSync(dir,out+dir,{recursive:true});
fs.mkdirSync(out+"payments");
// Explicit browser assets only. Never copy the repository or pilot pages.
const files = [
  "analytics-dashboard.css",
  "analytics-dashboard.js",
  "analytics-engine.js",
  "appointment-responses.js",
  "basket.html",
  "business-owner.html",
  "categories.js",
  "chat-launcher.js",
  "customer-account.html",
  "customer-auth.js",
  "customer-dashboard.css",
  "customer-dashboard.js",
  "customer-intelligence-engine.js",
  "facebook-api-config.js",
  "facebook-oauth.js",
  "facebook-pages.js",
  "facebook-products.css",
  "facebook-products.js",
  "index.html",
  "listing-approval-owner.css",
  "listing-approval-owner.js",
  "manifest.webmanifest",
  "marketplace-activity.js",
  "messaging-centre.css",
  "messaging-centre.js",
  "overview-dashboard.css",
  "overview-dashboard.js",
  "owner-bookings.css",
  "owner-bookings.js",
  "owner-order-viewer.css",
  "owner-order-viewer.js",
  "payment-selection.css",
  "payment-selection.js",
  "payments-dashboard.css",
  "payments-dashboard.js",
  "payments/paystack-checkout-flow.js",
  "payments/paystack-owner-capture.js",
  "product-customization.js",
  "publisher-referral.js",
  "publisher.css",
  "publisher.html",
  "publisher.js",
  "r2-media-display.js",
  "r2-media-migration-ui.js",
  "r2-media-upload-client.js",
  "service-bookings.css",
  "service-bookings.js",
  "shop-status.js",
  "storefront-analytics.js",
  "storefront.html",
  "sw.js",
  "theme.css",
  "theme.js"
];
for (const file of files) {
  let body = fs.readFileSync(file,"utf8");
  if (["business-owner.html","facebook-oauth.js","r2-media-display.js"].includes(file))
    body = body.replaceAll("storenest-eight.vercel.app", new URL(origin).hostname);
  if (file === "facebook-api-config.js")
    body = body.replace("? row.oauth_redirect_url :", "? "+JSON.stringify(redirect)+" :");
  fs.writeFileSync(out+file,body);
}
console.log(out);
