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
