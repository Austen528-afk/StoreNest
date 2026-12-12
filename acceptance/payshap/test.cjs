const { chromium } = require("playwright");
const { randomBytes, createHash } = require("node:crypto");
const assert = require("node:assert/strict");
const serve = require("./server.cjs");
const code = randomBytes(20).toString("hex"),
  port = 3108 + Number(process.argv[2] || 1440),
  origin = "http://127.0.0.1:" + port;
async function check() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const target = Number(process.argv[2] || 1440);
    await page.setViewportSize({ width: target, height: 900 });
    page.setDefaultTimeout(12000);
    page.on("pageerror", (e) => console.log(e.message));
    page.on("response", (r) => {
      if (r.status() >= 500) console.log(r.status(), r.url());
    });
    const api = page.request,
      headers = { origin, "x-storenest": "acceptance" };
    const post = (data) => api.post(origin + "/action", { headers, data });
    const status = async () => await (await api.get(origin + "/status")).json();
    assert.equal((await api.get(origin + "/app.js")).status(), 401);
    assert.equal((await post({ op: "open" })).status(), 401);
    assert.equal(
      (
        await api.post(origin + "/login", { headers, data: { code: "wrong" } })
      ).status(),
      401,
    );
    await page.goto(origin);
    await page.fill("input", code);
    await page.click("button");
    await page.fill("#customer", "Test name");
    const open = async () => {
      await page.click(".payment-payshap-button");
      await page.waitForSelector("#amount");
    };
    await open();
    assert.equal(
      (await api.post(origin + "/action", { data: { op: "open" } })).status(),
      403,
    );
    assert.equal((await post({ op: "open", cents: 1 })).status(), 409);
    const initial = await status();
    console.log(initial);
    assert.equal(initial.cents, 5900);
    await page.click("#back");
    assert.equal(await page.inputValue("#customer"), "Test name");
    await open();
    assert.equal((await status()).id, initial.id);
    const shot = async (name) => {
      for (const [width, height, label] of [
        [1440, 900, "desktop"],
        [1024, 768, "tablet"],
        [390, 844, "mobile"],
        [320, 640, "small"],
      ]) {
        if (width !== target) continue;
        await page.setViewportSize({ width, height });
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await page.screenshot({
          path: "evidence/ui/" + label + "-" + name + ".png",
          fullPage: true,
        });
      }
    };
    const wait = (state) => page.waitForSelector("#status." + state);
    const reset = async () => {
      const old = await page.textContent("#ref");
      await page.click("#reset");
      await page.waitForFunction(
        (ref) => document.querySelector("#ref").textContent !== ref,
        old,
      );
      await wait("pending");
    };
    const click = (op) => page.click('[data-op="' + op + '"]');
    await shot("pending");
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.click("#copy");
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      initial.reference,
    );
    await click("correct");
    await wait("verifying");
    await shot("verifying");
    await wait("verified");
    await page.waitForSelector("#proof:text('Accounting acknowledged')");
    await shot("verified");
    for (const op of [
      "correct",
      "under",
      "over",
      "reference",
      "duplicate",
      "failed",
      "delay",
    ]) {
      if (op !== "correct") {
        await reset();
        const start = Date.now();
        await click(op);
        await wait(
          ["duplicate", "delay"].includes(op)
            ? "verified"
            : op === "failed"
              ? "failed"
              : "review",
        );
        if (op === "delay") assert(Date.now() - start >= 5500);
        if (op === "under") await shot("rejected");
      }
      const result = await status();
      console.log(
        op,
        result.state,
        result.deliveries,
        result.confirmed,
        result.acknowledged,
      );
      assert.equal(result.deliveries, op === "duplicate" ? 2 : 1);
      assert.equal(
        result.confirmed,
        ["correct", "delay", "duplicate"].includes(op),
      );
      if (op === "correct") assert(result.acknowledged);
      assert.equal((await post({ op, id: result.id })).status(), 409);
    }
    await reset();
    await page.click("#cancel");
    await wait("cancelled");
    await reset();
    await page.waitForSelector("#status.expired", { timeout: 22000 });
    assert.equal(
      (await post({ op: "correct", id: (await status()).id })).status(),
      409,
    );
    await page.click("#logout");
    await page.waitForSelector("form");
    assert.equal((await api.get(origin + "/status")).status(), 401);
    console.log("PASS owner acceptance automation");
  } finally {
    await browser.close();
  }
}
let test;
serve({
  port,
  origin,
  ttl: 12,
  secretHash: createHash("sha256").update(code).digest("hex"),
  ready(stop) {
    test = check()
      .catch((e) => {
        console.error(e);
        process.exitCode = 1;
      })
      .finally(stop);
  },
});
