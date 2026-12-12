// Launch a fresh owner-only checkout on this machine. No command line secret.
const { join } = require("node:path");
const { randomBytes, createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const port = 3000,
  origin = "http://127.0.0.1:" + port;
if (process.arch !== "x64" || !["win32", "linux"].includes(process.platform))
  throw Error("Use Windows or Linux x64");
if (process.env.NODE_ENV && process.env.NODE_ENV !== "test")
  throw Error("Use a clean local terminal");
const modules = join(__dirname, "node_modules");
if (
  !process.env.NODE_PATH?.split(require("node:path").delimiter).includes(
    modules,
  )
) {
  const result = spawnSync(process.execPath, [__filename], {
    stdio: "inherit",
    env: { ...process.env, NODE_PATH: modules },
  });
  process.exit(result.status ?? 1);
}
process.env.NODE_ENV = "test";
process.env.PG_BIN = join(
  modules,
  "@embedded-postgres",
  process.platform === "win32" ? "windows-x64" : "linux-x64",
  "native",
  "bin",
);
const code = randomBytes(16).toString("hex");
require("./server.cjs")({
  origin,
  port,
  ttl: 300,
  secretHash: createHash("sha256").update(code).digest("hex"),
  ready(stop) {
    console.log(
      "Open",
      origin,
      "\nPrivate code",
      code,
      "\nPress Enter here to shut down and discard this test database.",
    );
    const close = () => {
      process.stdin.pause();
      stop();
    };
    process.stdin.once("data", close);
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
  },
}).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
