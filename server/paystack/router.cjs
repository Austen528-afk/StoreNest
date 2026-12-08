"use strict";

const { serverlessHandler } = require("./runtime.cjs");
const { storefrontConfigHandler } = require("./storefront-config.cjs");
const { getPaymentAccess } = require("./mode.cjs");

const METHODS = Object.freeze({
  initialize: "POST",
  callback: "GET",
  webhook: "POST",
  capture: "POST",
  release: "POST",
  status: "GET",
  reconcile: "POST",
  "storefront-config": "GET",
});
const MAX_JSON_BODY_BYTES = 1024 * 1024;

function createPaystackRouter({ handlers, env = process.env } = {}) {
  const routeHandlers = handlers || Object.fromEntries(
    Object.keys(METHODS).map(operation => [
      operation,
      operation === "storefront-config" ? storefrontConfigHandler({ env }) : serverlessHandler(operation),
    ]),
  );

  return async function paystackRouter(req, res) {
    const operation = resolveOperation(req?.query?.operation);
    if (!operation || typeof routeHandlers[operation] !== "function") {
      return sendError(res, 404, "payment_route_not_found");
    }

    // Evaluate before reading bodies or invoking any handler. The public storefront
    // configuration endpoint remains available when card payments are disabled.
    if (operation !== "storefront-config" && !getPaymentAccess(env).allowed) {
      return sendError(res, 503, "paystack_payments_disabled");
    }

    if (req.method === METHODS[operation] && METHODS[operation] === "POST" && operation !== "webhook") {
      try {
        const body = await readJsonBody(req);
        if (body !== undefined) req.body = body;
      } catch (error) {
        return sendError(res, error.status || 400, error.code || "invalid_request");
      }
    }

    return routeHandlers[operation](req, res);
  };
}

function resolveOperation(value) {
  return typeof value === "string" && Object.hasOwn(METHODS, value) ? value : null;
}

async function readJsonBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body.toString("utf8");
  if (typeof req.body === "string" || (req.body && typeof req.body === "object")) return req.body;
  if (!/^application\/json(?:\s*;|$)/i.test(header(req, "content-type") || "")) return undefined;
  if (!req || typeof req[Symbol.asyncIterator] !== "function") return undefined;

  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    if (length > MAX_JSON_BODY_BYTES) {
      const error = new Error("request_body_too_large");
      error.status = 413;
      error.code = "request_body_too_large";
      throw error;
    }
    chunks.push(bytes);
  }
  if (length === 0) return undefined;
  return Buffer.concat(chunks, length).toString("utf8");
}

function header(req, name) {
  const headers = req?.headers || {};
  return headers[name] ?? headers[name.toLowerCase()] ?? null;
}

function sendError(res, statusCode, error) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  return res.status(statusCode).json({ error });
}

module.exports = { createPaystackRouter, resolveOperation, METHODS, MAX_JSON_BODY_BYTES };
