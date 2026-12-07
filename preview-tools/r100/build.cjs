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

// Temporary build-only, single-reference verification. No public endpoint.
// Runs exclusively in isolated Preview; output is sanitized, never provider JSON.
async function checkAttemptFive(env) {
  if (env.VERCEL_ENV !== "preview" || env.VERCEL_GIT_COMMIT_REF !== "feat/paystack-card-payments"
      || env.PAYSTACK_TEST_MODE !== "true"
      || env.STORENEST_PAYMENT_SUPABASE_URL?.replace(/\/$/, "") !== "https://dkslrhxristaoenngegx.supabase.co"
      || !env.PAYSTACK_SECRET_KEY?.startsWith("sk_test_")) return;
  const result = {httpStatus:null, providerStatus:null, authorizationExists:"unknown", fundsReserved:"unknown", fundsCaptured:"unknown", errorCode:null};
  try {
    const { createPaystackTestClient } = require("../../server/paystack/client.cjs");
    const provider = createPaystackTestClient({env});
    const verified = await provider.verifyPreauthorization({reference:"sn-pre-lht.jhWsfb6J1xDCPWxOcA"});
    result.httpStatus = 200;
    const data = verified?.data;
    const allowed = ["pending","ongoing","abandoned","failed","success","authorized","reserved","captured","released","expired","cancelled"];
    result.providerStatus = allowed.includes(data?.status) ? data.status : "other";
    const matching = data?.reference === "sn-pre-lht.jhWsfb6J1xDCPWxOcA";
    if (!matching) {
      result.errorCode = "reference_mismatch";
    } else {
      const status = result.providerStatus;
      result.authorizationExists = ["authorized","reserved","captured","success"].includes(status) ? "yes" : ["failed","abandoned","released","expired","cancelled"].includes(status) ? "no" : "unknown";
      result.fundsReserved = ["reserved","captured"].includes(status) ? "yes" : "unknown";
      result.fundsCaptured = status === "captured" ? "yes" : "unknown";
    }
  } catch (error) {
    const match = /^Paystack request failed \((\d{3})\)$/.exec(error?.message ?? "");
    result.httpStatus = match ? Number(match[1]) : null;
    result.errorCode = result.httpStatus === 401 ? "authentication_rejected" : result.httpStatus === 404 ? "not_found" : result.httpStatus ? "provider_rejected" : "request_inconclusive";
  }
  console.log("SN_ATTEMPT5_VERIFY " + JSON.stringify(result));
}
if (require.main === module) void checkAttemptFive(process.env);
