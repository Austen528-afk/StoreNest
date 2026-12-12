"use strict";

const { createPaystackRouter } = require("../server/paystack/router.cjs");
const facebookStart = require("../server/facebook/oauth-start.cjs");
const facebookCallback = require("../server/facebook/oauth-callback.cjs");
const facebookPages = require("../server/facebook/pages.cjs");
const eftReceiver = require("../server/eft/receiver.cjs").createReceiver();
const bridgeReceiver = require("../server/bank-bridge/receiver.cjs").createReceiver();
const paystackRouter = createPaystackRouter();

// Reuse the existing API entrypoint to stay within Vercel's Hobby function limit.
// All original Paystack operations still use the original router unchanged.
module.exports = async function storeNestApiRouter(req, res) {
  const operation = req?.query?.operation;
  if (operation === "bridge-evidence" || operation === "bridge-enroll") return bridgeReceiver(req,res);
  if (operation === "eft-webhook") return eftReceiver(req,res);
  if (operation === "facebook-callback") return facebookCallback(req,res);
  if (operation === "facebook-pages" || operation === "facebook-start") {
    if (req.method === "POST" && req.body === undefined) {
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers?.["content-type"] || "")) {
        return res.status(415).json({error:"json_required"});
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 4096) return res.status(413).json({error:"request_too_large"});
        chunks.push(chunk);
      }
      try { req.body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
      catch { return res.status(400).json({error:"invalid_json"}); }
    }
    return operation === "facebook-pages" ? facebookPages(req,res) : facebookStart(req,res);
  }
  return paystackRouter(req,res);
};
module.exports.config = { api: { bodyParser: false } };
