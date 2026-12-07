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

/* One-time read-only diagnostic for Attempt 5; no public endpoint. */
async function verifyAttemptFiveOnce(env) {
  if (env.VERCEL_ENV !== "preview" ||
      env.VERCEL_GIT_COMMIT_REF !== "feat/paystack-card-payments" ||
      env.PAYSTACK_TEST_MODE !== "true" ||
      env.STORENEST_PAYMENT_SUPABASE_URL?.replace(/\\/$/, "") !== "https://dkslrhxristaoenngegx.supabase.co" ||
      !env.PAYSTACK_SECRET_KEY?.startsWith("sk_test_")) {
    console.log("SN_ATTEMPT5_RECHECK " + JSON.stringify({performed:false,reason:"preview_guard"}));
    return;
  }
  const result = {performed:true,httpStatus:null,providerStatus:null,referenceMatches:null,errorCode:null};
  try {
    const {createPaystackTestClient} = require("../../server/paystack/client.cjs");
    const client = createPaystackTestClient({env});
    const response = await client.verifyPreauthorization({reference:"sn-pre-lht.jhWsfb6J1xDCPWxOcA"});
    result.httpStatus = 200;
    result.referenceMatches = response?.data?.reference === "sn-pre-lht.jhWsfb6J1xDCPWxOcA";
    const allowed = ["pending","ongoing","authorized","reserved","captured","released","failed","abandoned","success","expired","cancelled"];
    result.providerStatus = allowed.includes(response?.data?.status) ? response.data.status : "other";
  } catch (error) {
    const match = /^Paystack request failed \\((\\d{3})\\)$/.exec(error?.message ?? "");
    result.httpStatus = match ? Number(match[1]) : null;
    result.errorCode = result.httpStatus === 401 ? "authentication_rejected" :
      result.httpStatus === 404 ? "not_found" :
      result.httpStatus ? "provider_rejected" : "request_inconclusive";
  }
  console.log("SN_ATTEMPT5_RECHECK " + JSON.stringify(result));
}
if (require.main === module) void verifyAttemptFiveOnce(process.env);
