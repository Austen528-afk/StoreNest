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
