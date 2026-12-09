"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const start = require("../api/facebook/oauth/start.js");
const callback = require("../api/facebook/oauth/callback.js");

function response() {
  return {
    statusCode: 200, headers: {}, body: null,
    setHeader(key, value) { this.headers[key] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; }
  };
}
test("OAuth start reports unavailable without server credential", async () => {
  const prev = process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  try {
    const res = response();
    await start({method:"GET",headers:{}},res);
    assert.equal(res.statusCode,200);
    assert.equal(res.body.available,false);
  } finally {
    if(prev===undefined) delete process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
    else process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY=prev;
  }
});
test("OAuth rejects anonymous POST before any provider request", async () => {
  const prevKey=process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  const prevId=process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID;
  process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY="test-only";
  process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID="123456789";
  try {
    const res=response();
    await start({method:"POST",headers:{"content-type":"application/json"},
      body:{businessId:"00000000-0000-4000-8000-000000000001"}},res);
    assert.equal(res.statusCode,401);
    assert.equal(res.body.error,"sign_in_required");
  } finally {
    if(prevKey===undefined)delete process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
    else process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY=prevKey;
    if(prevId===undefined)delete process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID;
    else process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID=prevId;
  }
});
test("OAuth callback rejects missing state cookie", async () => {
  const prev=process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY="test-only";
  try {
    const res=response();
    await callback({method:"GET",headers:{cookie:""},query:{state:"a".repeat(64),code:"dummy"}},res);
    assert.equal(res.statusCode,400);
    assert.match(res.body,/cancelled or invalid/);
  } finally {
    if(prev===undefined)delete process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
    else process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY=prev;
  }
});
