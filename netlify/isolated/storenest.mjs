import { Readable } from "node:stream";
import routes from "../../vercel.json" with { type: "json" };
import site from "../../server/facebook/origin.cjs";
import api from "../../api/paystack.js";
import status from "../../api/r2-media-status.js";
import media from "../../api/r2-media-url.js";
import upload from "../../api/r2-media-upload-url.js";
import verify from "../../api/r2-media-verify-upload.js";

// Only the local Node test runner may use this adapter. No platform routing config.
if (!process.env.NODE_TEST_CONTEXT || process.env.NETLIFY)
  throw new Error("Isolated test fixture only");

// This function serves only the primary origin. Reuse existing production
// guards (including disabled Paystack), never emulate a privileged preview.
process.env.VERCEL_ENV = "production";
const mediaRoutes = new Map([
  ["/api/r2-media-status", status], ["/api/r2-media-url", media],
  ["/api/r2-media-upload-url", upload], ["/api/r2-media-verify-upload", verify]
]);
const operations = new Map(routes.rewrites.filter(r => r.source.startsWith("/api/"))
  .map(r => [r.source, new URL(r.destination, site.origin).searchParams.get("operation")]));

function resolve(url) {
  const path = url.pathname;
  if (mediaRoutes.has(path)) return {handler:mediaRoutes.get(path), query:{}};
  const match = /^\/(shop|advert)\/([^/]+)\/([^/]+)(?:\/([^/]+))?$/.exec(path);
  if (match && (match[1] === "advert") === Boolean(match[4])) {
    return {handler:api, query:{operation:"product-share", slug:match[2], item:match[3],
      art:match[4], business:url.searchParams.get("business")}};
  }
  if (!operations.has(path)) return;
  const query = Object.create(null);
  for (const [key,value] of url.searchParams) {
    if (key in query) return;
    query[key] = value;
  }
  query.operation = operations.get(path);
  return {handler:api, query};
}

export default async function storenest(request) {
  const url = new URL(request.url);
  const route = resolve(url);
  const headers = new Headers({"cache-control":"no-store","x-content-type-options":"nosniff"});
  if (!process.env.STORENEST_PUBLIC_ORIGIN || url.origin !== site.origin || !route)
    return new Response(null,{status:404,headers});

  const req = request.body ? Readable.fromWeb(request.body) : Readable.from([]);
  req.method = request.method;
  req.url = url.pathname + url.search;
  req.query = route.query;
  req.headers = {...Object.fromEntries(request.headers),host:url.host,"x-forwarded-host":url.host};
  let body;
  const res = {
    statusCode:200,
    status(code) { this.statusCode = code; return this; },
    setHeader(key,value) { headers.set(key,value); },
    json(value) { headers.set("content-type","application/json; charset=utf-8"); this.end(JSON.stringify(value)); },
    send(value) { if (!headers.has("content-type")) headers.set("content-type","text/html; charset=utf-8"); this.end(value); },
    end(value) { body = value; }
  };
  try {
    // Only media handlers expect parsed bodies. Preserve raw webhook bytes.
    if (route.handler !== api && request.method === "POST") {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 65536) return new Response(null,{status:413,headers});
        chunks.push(chunk);
      }
      req.body = Buffer.concat(chunks).toString("utf8");
    }
    await route.handler(req,res);
    return new Response(req.method === "HEAD" ? null : body,{status:res.statusCode,headers});
  } catch {
    return new Response(null,{status:500,headers:{"cache-control":"no-store"}});
  }
}
