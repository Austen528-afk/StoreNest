"use strict";
// Standalone owner acceptance host. Never mount on a StoreNest API or point at an existing DB.
const http = require("node:http"),
  fs = require("node:fs"),
  path = require("node:path");
const {
  randomBytes,
  randomUUID: uuid,
  createHash,
  timingSafeEqual,
} = require("node:crypto");
const { handoffFixture } = require("../../tests/payshap/simulator.cjs");
const fixtures = require("../../tests/payshap/fixtures.cjs");
const expected = require("../../server/payshap/expected-test.cjs");
const { startDetector } = require("../../server/payshap/detector-test.cjs");
const { startHandoff } = require("../../server/payshap/handoff-test.cjs");
const token = () => randomBytes(32).toString("base64url");
const digest = (value) => createHash("sha256").update(value).digest();
const files = new Map(
  Object.entries({
    "/": "checkout.html",
    "/app.js": "app.js",
    "/style.css": "style.css",
    "/selector.js": "../../payment-selection.js",
    "/selector.css": "../../payment-selection.css",
    "/login": "login.html",
    "/login.js": "login.js",
  }).map(([url, file]) => [url, fs.readFileSync(path.join(__dirname, file))]),
);
const choices = new Set([
  "correct",
  "under",
  "over",
  "reference",
  "delay",
  "duplicate",
  "failed",
]);
function deny(code = 400) {
  throw Object.assign(Error("Rejected"), { http: code });
}
async function json(req, origin) {
  if (
    req.headers.origin !== origin ||
    req.headers["content-type"] !== "application/json" ||
    req.headers["x-storenest"] !== "acceptance"
  )
    deny(403);
  let body = "";
  for await (const part of req) {
    body += part;
    if (body.length > 512) deny(413);
  }
  try {
    const data = JSON.parse(body);
    if (data && Object.getPrototypeOf(data) === Object.prototype) return data;
  } catch {}
  deny();
}
async function serve(
  config,
  db,
  backend,
  detector,
  provider,
  ledger,
  consumer,
) {
  const { origin, secretHash, port, ttl, ready } = config;
  const local = origin === "http://127.0.0.1:" + port;
  if (!local && !/^https:\/\/[a-z0-9-]+\.vercel\.run$/.test(origin))
    throw Error("Unapproved host");
  if (
    !/^[a-f0-9]{64}$/.test(secretHash) ||
    !Number.isInteger(ttl) ||
    ttl < 4 ||
    ttl > 900
  )
    throw Error("Invalid fixture");
  const ownerHash = Buffer.from(secretHash, "hex");
  const name = local ? "sn_local" : "__Host-sn_owner";
  const cookie =
    "; Path=/; HttpOnly; SameSite=Strict" + (local ? "" : "; Secure");
  const sessions = new Map();
  const f = await fixtures(db, backend);
  await f.query(
    "insert into public.business_owner_profiles values($1,'Synthetic merchant',null)",
    [f.other],
  );
  await f.query("update public.businesses set name='DINOS' where id=$1", [
    f.store,
  ]);
  await f.query(
    "update public.business_items set name='DINOS meal',price=59 where id=$1",
    [f.item],
  );
  await f.rotate(2, ttl);
  const execute = expected(backend, (s) => s.customer);
  const workers = await startDetector(detector, {
    enabled: true,
    workers: 2,
    interval: 1250,
    observeMs: 1800,
  });
  const handoff = await startHandoff(ledger, consumer, {
    enabled: true,
    interval: 300,
  });
  async function create(s) {
    if (s.current) return;
    // The browser supplies no price, business, order ID, reference or customer ID.
    const item = await f.one(
      "select price from public.business_items where id=$1 and business_id=$2 and is_available",
      [f.item, f.store],
    );
    const input = await f.order({
      customer: s.customer,
      items: [{ item_id: f.item, quantity: 1 }],
      subtotal: item.price,
    });
    const p = await execute(s, "create", input);
    s.current = { p, receipt: null, choice: null, order: input.order };
  }
  async function read(s) {
    const a = s.current;
    if (!a) return null;
    const p = await execute(s, "read", { id: a.p.id });
    const row = await f.one(
      `select j.detected_at,d.reason,
       (select count(*)::int from payshap_test.deliveries where receipt_id=i.receipt_id) deliveries,
       c.id is not null confirmed, r.id is not null booked, h.receipt is not null sent,
       ack.outcome='received_in_suspense' acknowledged
      from payshap_test.inbox i left join payshap_test.jobs j using(receipt_id)
      left join payshap_test.decisions d using(receipt_id)
      left join payshap_test.confirmations c on c.receipt_id=i.receipt_id and c.attempt_id=$2 and c.order_id=$3
      left join payshap_test.receipts r on r.confirmation=c.id
      left join accounting_stub.incoming h on h.receipt=r.id
      left join accounting_stub.acknowledgements ack on ack.receipt=h.receipt
      where i.receipt_id=$1 and i.transaction_id=$4`,
      [a.receipt, p.id, a.order, a.tx],
    );
    let state = "pending";
    if (["cancelled", "expired"].includes(p.status)) state = p.status;
    else if (a.error || workers.stats.error) state = "unavailable";
    else if (p.verification === "review") state = "review";
    else if (row?.reason === "failed") state = "failed";
    else if (row?.reason && row.reason !== "matched") state = "review";
    else if (
      p.status === "matched" &&
      p.verification === "verified" &&
      row?.confirmed &&
      row.reason === "matched"
    )
      state = "verified";
    else if (row) state = row.detected_at ? "verifying" : "detected";
    else if (a.receipt) state = "unavailable";
    return {
      id: p.id,
      cents: Number(p.amountCents),
      reference: p.reference,
      expires: p.expiresAt,
      state,
      choice: a.choice,
      delayed: !!a.timer,
      deliveries: row?.deliveries || 0,
      confirmed: !!row?.confirmed,
      booked: !!row?.booked,
      sent: !!row?.sent,
      acknowledged: !!row?.acknowledged,
    };
  }
  async function send(s, a) {
    a.timer = null;
    if (
      s.current !== a ||
      s.until <= Date.now() ||
      (await execute(s, "read", { id: a.p.id })).status !== "pending"
    )
      return;
    const now = new Date().toISOString();
    const e = {
      schemaVersion: 1,
      environment: "test",
      provider: "fixture-a",
      eventId: uuid(),
      transactionId: a.tx,
      type: "credit",
      direction: "incoming",
      status: a.choice === "failed" ? "failed" : "confirmed",
      reference: a.choice === "reference" ? "UNMATCHED" : a.p.reference,
      amountCents:
        Number(a.p.amountCents) +
        (a.choice === "under" ? -1 : a.choice === "over" ? 1 : 0),
      currency: "ZAR",
      destinationId: f.dest,
      destinationVersion: 2,
      occurredAt: now,
      providerAt: now,
    };
    const received = await Promise.all(
      Array.from({ length: a.choice === "duplicate" ? 2 : 1 }, () =>
        provider.deliver(e),
      ),
    );
    const last = received.map((x) => x.at(-1));
    if (last.some((x) => x.status !== 200 || x.receipt !== last[0].receipt))
      throw Error("Delivery failed");
    a.receipt = last[0].receipt;
  }
  function serial(s, fn) {
    const result = s.queue.then(fn);
    s.queue = result.catch(() => {});
    return result;
  }
  async function action(s, data) {
    const { op, id } = data,
      a = s.current;
    if (op === "open" && Object.keys(data).length === 1) {
      await create(s);
      return read(s);
    }
    if (!a || id !== a.p.id || Object.keys(data).sort().join(",") !== "id,op")
      deny(409);
    if (op === "reset" || op === "cancel") {
      clearTimeout(a.timer);
      a.timer = null;
      await execute(s, "cancel", { id });
      if (op === "reset") {
        s.current = null;
        await create(s);
      }
    } else {
      if (!choices.has(op) || a.choice || (await read(s)).state !== "pending")
        deny(409);
      a.choice = op;
      a.tx = uuid();
      const deliver = () =>
        send(s, a).catch(() => {
          a.error = true;
        });
      if (op === "delay") a.timer = setTimeout(() => serial(s, deliver), 5500);
      else await deliver();
    }
    return read(s);
  }
  let failures = [];
  const server = http.createServer(
    { requestTimeout: 8000, headersTimeout: 6000 },
    async (req, res) => {
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
      );
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("X-Content-Type-Options", "nosniff");
      const reply = (status, data) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      };
      try {
        if (req.headers.host !== new URL(origin).host) deny(403);
        const id = (req.headers.cookie || "")
          .split(/; */)
          .find((x) => x.startsWith(name + "="))
          ?.slice(name.length + 1);
        for (const [key, s] of sessions)
          if (s.until <= Date.now()) {
            clearTimeout(s.current?.timer);
            sessions.delete(key);
          }
        const s = sessions.get(id);
        if (req.method === "POST" && req.url === "/login") {
          failures = failures.filter((x) => x > Date.now() - 60000);
          if (failures.length >= 12) deny(429);
          const { code } = await json(req, origin);
          if (
            typeof code !== "string" ||
            !timingSafeEqual(ownerHash, digest(code))
          ) {
            failures.push(Date.now());
            deny(401);
          }
          if (sessions.size >= 16) deny(429);
          const key = token(),
            customer = uuid();
          await f.query("insert into auth.users values($1)", [customer]);
          sessions.set(key, {
            customer,
            until: Date.now() + 2700000,
            queue: Promise.resolve(),
          });
          res.setHeader(
            "Set-Cookie",
            name + "=" + key + cookie + "; Max-Age=2700",
          );
          return reply(200, { ok: true });
        }
        if (req.method === "GET" && files.has(req.url)) {
          const file = !s && req.url === "/" ? "/login" : req.url;
          if (!s && !["/login", "/login.js", "/style.css"].includes(file))
            deny(401);
          res.writeHead(200, {
            "Content-Type":
              (file.endsWith(".js")
                ? "text/javascript"
                : file.endsWith(".css")
                  ? "text/css"
                  : "text/html") + "; charset=utf-8",
          });
          return res.end(files.get(file));
        }
        if (!s) deny(401);
        if (req.method === "GET" && req.url === "/status")
          return reply(200, await serial(s, () => read(s)));
        if (req.method !== "POST" || req.url !== "/action") deny(404);
        const data = await json(req, origin);
        if (data.op === "logout") {
          clearTimeout(s.current?.timer);
          sessions.delete(id);
          res.setHeader("Set-Cookie", name + "=" + cookie + "; Max-Age=0");
          return reply(200, {});
        }
        s.times = (s.times || []).filter((t) => t > Date.now() - 60000);
        if (s.times.length >= 60) deny(429);
        s.times.push(Date.now());
        return reply(200, await serial(s, () => action(s, data)));
      } catch (error) {
        reply(error.http || 503, { error: "Request unavailable" });
      }
    },
  );
  try {
    await new Promise((resolve, reject) =>
      server
        .once("error", reject)
        .listen(port, local ? "127.0.0.1" : "0.0.0.0", resolve),
    );
    await new Promise((resolve) => {
      ready(resolve);
    });
  } finally {
    for (const s of sessions.values()) clearTimeout(s.current?.timer);
    server.closeAllConnections();
    server.close();
    await handoff.stop();
    await workers.stop();
  }
}
module.exports = (config) => handoffFixture((...p) => serve(config, ...p));
if (require.main === module) {
  module
    .exports({
      origin: process.env.OWNER_ORIGIN,
      port: 3000,
      ttl: 300,
      secretHash: process.env.OWNER_HASH,
      ready(stop) {
        console.log("Acceptance ready");
        process.once("SIGTERM", stop);
        process.once("SIGINT", stop);
      },
    })
    .catch(() => {
      console.error("Acceptance startup failed");
      process.exitCode = 1;
    });
}
