"use strict";
// Never derive canonical links or OAuth callbacks from a request header.
const legacy = "https://storenest-eight.vercel.app";
const origin = process.env.STORENEST_PUBLIC_ORIGIN ?? legacy;
if (!/^https:\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(origin) || new URL(origin).origin !== origin)
  throw Error("Invalid StoreNest public origin");

const path = "/api/facebook/oauth/callback";
// The existing SQL functions return the original fixed URI. Validate that
// configuration independently of the trusted deployment's callback.
const acceptsRedirect = value => value === legacy + path || value === origin + path;
module.exports = {origin, redirect: origin + path, acceptsRedirect};

// Only select literal approved hosts or the deployment's explicitly configured origin.
// The callback must receive the same host-only state cookie as the start request.
const loginOrigins = new Set([legacy, origin, "https://www.storenest.co.za"]);
module.exports.loginOrigin = headers => {
  const host = headers?.host;
  return [...loginOrigins].find(value => (!host ? value === origin : new URL(value).host === host)
    && (!headers?.origin || headers.origin === value));
};
