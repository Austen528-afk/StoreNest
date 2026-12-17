"use strict";

// Offline preflight only. Never expose this module as a public endpoint.
// Names are StoreNest settings, not a claim about Callpay's wire protocol.
function inspectMerchantConfig(env = process.env) {
  const mode = env.STORENEST_CALLPAY_MODE ?? "disabled";
  const issues = [];
  let accountKey;
  if (mode === "sandbox") {
    if (env.VERCEL_ENV === "production") issues.push("production_forbidden");
    if (Object.keys(env).some(name =>
      /^(NEXT_PUBLIC|VITE|REACT_APP|PUBLIC)_.*(CALLPAY|EFTSECURE).*_(USERNAME|PASSWORD|SECRET|TOKEN|API_KEY)$/i.test(name)
    )) issues.push("public_credentials_forbidden");
    if (env.STORENEST_CALLPAY_ACQUIRING !== "own") issues.push("own_acquiring_required");
    const key = env.STORENEST_CALLPAY_SANDBOX_ACCOUNT_KEY;
    if (typeof key !== "string" || !/^sandbox_[A-Za-z0-9_-]{1,120}$/.test(key)) {
      issues.push("invalid_sandbox_account_key");
    }
    for (const field of ["USERNAME", "PASSWORD"]) {
      const value = env["STORENEST_CALLPAY_SANDBOX_API_" + field];
      if (typeof value !== "string" || !value.trim() ||
          (field === "USERNAME" && value.includes(":")) || /[\x00-\x1f\x7f]/.test(value)) {
        issues.push("invalid_api_" + field.toLowerCase());
      }
    }
    if (!issues.length) accountKey = key;
  } else if (mode !== "disabled") {
    issues.push("unsupported_mode");
  }
  return Object.freeze({
    status: issues.length ? "blocked" : accountKey ? "sandbox_fields_present" : "disabled",
    accountKey, issues: Object.freeze(issues),
    apiVerified: false, receivingAccountVerified: false,
    marketplaceApproved: false, paymentsEnabled: false
  });
}

if (require.main === module) {
  const { status, issues } = inspectMerchantConfig();
  console.log(JSON.stringify({ status, issues, paymentsEnabled: false }));
  if (status !== "sandbox_fields_present") process.exitCode = 1;
}

module.exports = { inspectMerchantConfig };
