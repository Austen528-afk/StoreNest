"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const file = require.resolve("../server/callpay/merchant-config.cjs");
const { inspectMerchantConfig } = require(file);
const { createExpectation } = require("../server/callpay/eftsecure.cjs");
const sample = {
  STORENEST_CALLPAY_MODE: "sandbox",
  STORENEST_CALLPAY_ACQUIRING: "own",
  STORENEST_CALLPAY_SANDBOX_ACCOUNT_KEY: "sandbox_demo",
  STORENEST_CALLPAY_SANDBOX_API_USERNAME: "synthetic-user",
  STORENEST_CALLPAY_SANDBOX_API_PASSWORD: "synthetic-pass"
};

test("defaults off and ignores credentials when disabled", () => {
  for (const env of [{}, { ...sample, STORENEST_CALLPAY_MODE: "disabled" }]) {
    assert.equal(inspectMerchantConfig(env).status, "disabled");
  }
});
for (const [field, value] of [
  ["MODE", "live"], ["MODE", "SANDBOX"], ["ACQUIRING", "callpay"],
  ["SANDBOX_ACCOUNT_KEY", "production"], ["SANDBOX_ACCOUNT_KEY", "sandbox_"],
  ["SANDBOX_API_USERNAME", " "], ["SANDBOX_API_PASSWORD", "a\nb"],
  ["SANDBOX_API_PASSWORD", undefined]
]) {
  test("blocks invalid " + field + " (" + String(value).length + " chars)", () => {
    const result = inspectMerchantConfig({ ...sample, ["STORENEST_CALLPAY_" + field]: value,
      STORENEST_CALLPAY_LIVE_API_PASSWORD: "ignored" });
    assert.equal(result.status, "blocked");
    assert.equal(result.accountKey, undefined);
    assert.equal(result.paymentsEnabled, false);
  });
}
test("sandbox alias fits Step 1 without verifying or enabling anything", () => {
  const config = inspectMerchantConfig(sample);
  assert.equal(config.status, "sandbox_fields_present");
  const exp = createExpectation({ accountKey: config.accountKey, businessId: "test",
    kind: "order", payableId: "one", amountCents: 2000 });
  assert.equal(exp.accountKey, "sandbox_demo");
  for (const flag of ["apiVerified", "receivingAccountVerified", "marketplaceApproved", "paymentsEnabled"])
    assert.equal(config[flag], false);
  assert.doesNotMatch(JSON.stringify(config), /synthetic/);
});
test("CLI never prints account or credentials and fails closed", () => {
  for (const env of [sample, {}, { ...sample, STORENEST_CALLPAY_MODE: "live" }]) {
    const child = spawnSync(process.execPath, [file], { env, encoding: "utf8" });
    assert.equal(child.status, env === sample ? 0 : 1);
    assert.doesNotMatch(child.stdout + child.stderr, /synthetic|sandbox_demo/);
    assert.equal(JSON.parse(child.stdout).paymentsEnabled, false);
  }
});

const { checkSandboxLookup } = require("../server/callpay/sandbox-lookup.cjs");
const args = { env: sample, transactionId: "test_123" };
test("no default network or caller-selected endpoint", async () => {
  const result = await checkSandboxLookup({ ...args, url: "https://example.invalid" });
  assert.equal(result.status, "transport_unconfigured");
});
test("rejects unsafe environments and paths before invoking transport", async () => {
  let calls = 0;
  const transport = () => calls++;
  for (const changes of [
    { VERCEL_ENV: "production" }, { STORENEST_CALLPAY_MODE: "live" },
    { STORENEST_CALLPAY_SANDBOX_API_USERNAME: "name:extra" },
    { NEXT_PUBLIC_STORENEST_CALLPAY_SANDBOX_API_PASSWORD: "example" },
    { VITE_CALLPAY_API_KEY: "example" }
  ]) {
    const result = await checkSandboxLookup({ ...args, env: { ...sample, ...changes }, transport });
    assert.equal(result.status, "configuration_blocked");
  }
  for (const transactionId of ["../other", "a?b", "a%2Fb", "a#b", "", null, "a".repeat(129)]) {
    const result = await checkSandboxLookup({ ...args, transactionId, transport });
    assert.equal(result.status, "invalid_test_id");
  }
  assert.equal(calls, 0);
});
test("reads a synthetic transaction once without exposing response or granting access", async () => {
  let request;
  const result = await checkSandboxLookup({ ...args, transport: input => {
    request = input;
    return { status: 200, body: "sensitive" };
  } });
  assert.equal(request.method, "GET");
  assert.equal(request.path, "/api/v1/gateway-transaction/test_123");
  assert.equal(request.headers.get("Authorization"),
    "Basic " + Buffer.from("synthetic-user:synthetic-pass").toString("base64"));
  assert.equal(request.redirect, "error");
  assert.equal(request.cache, "no-store");
  assert.ok(request.signal instanceof AbortSignal);
  assert.deepEqual(result, { status: "response_unverified", apiVerified: false, paymentsEnabled: false });
});
for (const [status, expected] of [[401,"access_denied"], [403,"access_denied"],
  [404,"not_found"], [429,"rate_limited"], [500,"unexpected_response"],
  [302,"redirect_blocked"], [0,"transport_error"]]) {
  test("sanitizes lookup outcome " + status, async () => {
    let calls = 0;
    const result = await checkSandboxLookup({ ...args, transport: () => {
      calls++;
      if (!status) throw new Error("sensitive");
      return { status, redirected: status === 302 };
    } });
    assert.equal(calls, 1);
    assert.deepEqual(result, { status: expected, apiVerified: false, paymentsEnabled: false });
  });
}
