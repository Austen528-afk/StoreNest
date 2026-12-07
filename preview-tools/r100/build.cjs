"use strict";
const fs = require("node:fs");
const path = require("node:path");

function build(env, root) {
  if (env.VERCEL_ENV !== "preview" || env.VERCEL_GIT_COMMIT_REF !== "feat/paystack-card-payments"
      || env.PAYSTACK_TEST_MODE !== "true"
      || env.STORENEST_PAYMENT_SUPABASE_URL?.replace(/\/$/, "") !== "https://dkslrhxristaoenngegx.supabase.co") return;

  const file = path.join(root, "customer-account.html");
  const page = fs.readFileSync(file, "utf8");
  const marker = "/* preview profile extension */";
  if (page.split(marker).length !== 2) throw new Error("Missing unique customer profile extension point");
  const source = fs.readFileSync(path.join(__dirname, "profile.js"), "utf8");
  fs.writeFileSync(file, page.replace(marker, () => source));
}

if (require.main === module) build(process.env, process.cwd());
module.exports = { build };

// Temporary build-only credential check. No HTTP handler or user-controlled input.
async function checkTestSubaccount(env) {
  if (env.VERCEL_ENV !== "preview" || env.VERCEL_GIT_COMMIT_REF !== "feat/paystack-card-payments" ||
      env.PAYSTACK_TEST_MODE !== "true" ||
      env.STORENEST_PAYMENT_SUPABASE_URL?.replace(/\/$/, "") !== "https://dkslrhxristaoenngegx.supabase.co" ||
      !env.PAYSTACK_SECRET_KEY?.startsWith("sk_test_")) return;
  const code = "ACCT_cptu3ycg0x7z51r";
  const result = {httpStatus:null, subaccountMatches:null, domainTest:null, errorCode:null};
  try {
    const res = await fetch("https://api.paystack.co/subaccount/" + code, {
      method:"GET", headers:{Authorization:"Bearer " + env.PAYSTACK_SECRET_KEY, Accept:"application/json"},
      redirect:"manual", signal:AbortSignal.timeout(12000)
    });
    result.httpStatus = res.status;
    const body = await res.json().catch(() => null);
    if (res.ok && body?.status === true && body.data) {
      result.subaccountMatches = body.data.subaccount_code === code;
      result.domainTest = body.data.domain === "test";
    } else {
      const allowed = ["invalid_key","invalid_params","not_found","unauthorized","access_denied"];
      result.errorCode = allowed.includes(body?.code) ? body.code : "provider_error";
    }
  } catch { result.errorCode = "request_inconclusive"; }
  console.log("SN225F_RESULT " + JSON.stringify(result));
}
if (require.main === module) void checkTestSubaccount(process.env);
