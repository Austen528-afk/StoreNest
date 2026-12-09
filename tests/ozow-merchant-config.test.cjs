"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { readOzowConfiguration, createConfiguredOzowClient } = require("../server/ozow/config.cjs");

test("Ozow is disabled by default without merchant credentials", () => {
  assert.deepEqual(readOzowConfiguration({}), { enabled: false, environment: "production" });
  assert.equal(createConfiguredOzowClient({ env: {} }), null);
});

test("Ozow enabled without merchant credentials fails closed", () => {
  assert.throws(() => readOzowConfiguration({ OZOW_ENABLED: "true" }), /credentials are incomplete/);
});

test("Production Ozow requires separate live-payments opt-in", () => {
  assert.throws(() => readOzowConfiguration({
    OZOW_ENABLED: "true", OZOW_CLIENT_ID: "test",
    OZOW_CLIENT_SECRET: "test", OZOW_SITE_CODE: "test"
  }), /not been explicitly enabled/);
});

test("Configured staging client uses isolated staging environment", () => {
  const config = readOzowConfiguration({
    OZOW_ENABLED: "true", OZOW_ENVIRONMENT: "staging",
    OZOW_CLIENT_ID: "test", OZOW_CLIENT_SECRET: "test", OZOW_SITE_CODE: "test"
  });
  assert.equal(config.enabled, true);
  assert.equal(config.environment, "staging");
});

test("Invalid configured environment fails closed even if disabled", () => {
  assert.throws(() => readOzowConfiguration({ OZOW_ENVIRONMENT: "local" }), /Invalid OZOW_ENVIRONMENT/);
});
