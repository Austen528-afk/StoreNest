"use strict";
const {execFile} = require("node:child_process");
const {promisify} = require("node:util");
const {setTimeout:delay} = require("node:timers/promises");
const exec = promisify(execFile);

async function run(env) {
  if (env.NODE_ENV !== "development" || env.VERCEL || env.VERCEL_ENV ||
      env.PGHOST !== "127.0.0.1" || !/^\d{1,5}$/.test(env.PGPORT || "") ||
      ![env.PGUSER, env.PGDATABASE].every(v => typeof v === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(v)))
    throw new Error("Configure a loopback development database for the retry worker.");
  const connection = {PATH:env.PATH, PGHOST:env.PGHOST, PGPORT:env.PGPORT, PGUSER:env.PGUSER,
    PGDATABASE:env.PGDATABASE, PGPASSWORD:env.PGPASSWORD || "", PGCONNECT_TIMEOUT:"3"};
  let unavailable = false;
  for (;;) {
    try {
      const {stdout} = await exec("psql", ["-XqAtw","-v","ON_ERROR_STOP=1","-c",
        "set role eft_detection_worker; select storenest_private.retry_development_eft_detections()"],
        {env:connection,timeout:10000});
      unavailable = false;
      if (stdout.trim() === "32") continue;
    } catch {
      if (!unavailable) console.error("EFT detection retry database unavailable; durable jobs remain queued.");
      unavailable = true;
    }
    await delay(1000);
  }
}
if (require.main === module) run(process.env).catch(error=>{console.error(error.message);process.exitCode=1;});
