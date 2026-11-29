"use strict";

const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const zlib = require("node:zlib");

const playwrightModule = process.env.STORENEST_PLAYWRIGHT_MODULE || "playwright";
const { chromium } = require(playwrightModule);

const BASELINE_DIR = path.resolve(process.argv[2] || "");
const OPTIMIZED_DIR = path.resolve(process.argv[3] || "");
const requestedRuns = Number(process.env.STORENEST_PERF_RUNS || 5);
const RUNS = Number.isFinite(requestedRuns) ? Math.max(1, requestedRuns) : 5;
const OUTPUT = path.resolve(process.env.STORENEST_PERF_OUTPUT || "performance-results.json");
const REPORT = path.resolve(process.env.STORENEST_PERF_REPORT || "performance-report.md");

if (!fs.existsSync(path.join(BASELINE_DIR, "index.html")) || !fs.existsSync(path.join(OPTIMIZED_DIR, "index.html"))) {
  throw new Error("Pass the baseline and optimized StoreNest source directories.");
}

const PROFILES = [
  { name: "desktop-broadband", viewport: { width: 1440, height: 900 }, dpr: 1, mobile: false, latencyMs: 20, downloadBps: 2500000, uploadBps: 625000, cpuRate: 1, connectionType: "wifi" },
  { name: "mobile-4g", viewport: { width: 390, height: 844 }, dpr: 3, mobile: true, latencyMs: 70, downloadBps: 1125000, uploadBps: 187500, cpuRate: 2, connectionType: "cellular4g" },
  { name: "mobile-slow-3g", viewport: { width: 390, height: 844 }, dpr: 3, mobile: true, latencyMs: 400, downloadBps: 50000, uploadBps: 37500, cpuRate: 4, connectionType: "cellular3g" }
];

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".avif": "image/avif",
  ".gif": "image/gif", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf"
};
const COMPRESSIBLE = /^(text\/|application\/(?:javascript|json|manifest\+json))/i;

function createStaticServer(initialRoot) {
  let root = path.resolve(initialRoot);
  const served = [];
  const probes = { api: 0, private: 0, noStore: 0, authorized: 0, publicCache: 0 };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = decodeURIComponent(url.pathname);
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "cache-control": "no-store" });
      res.end();
      return;
    }
    const probe = {
      "/api/perf-probe.js": ["api", "public, max-age=3600"],
      "/private-probe.js": ["private", "private, max-age=3600"],
      "/no-store-probe.js": ["noStore", "no-store"],
      "/authorized-probe.js": ["authorized", "public, max-age=3600"],
      "/public-cache-probe.js": ["publicCache", "public, max-age=3600"]
    }[pathname];
    if (probe) {
      probes[probe[0]]++;
      const body = Buffer.from("window.__storeNestPerfCacheProbe = true;");
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "content-length": body.length, "cache-control": probe[1] });
      res.end(req.method === "HEAD" ? undefined : body);
      return;
    }

    let file = path.resolve(root, `.${pathname === "/" ? "/index.html" : pathname}`);
    if (!file.startsWith(root + path.sep) && file !== root) {
      res.writeHead(403, { "cache-control": "no-store" });
      res.end();
      return;
    }
    try {
      if ((await fs.promises.stat(file)).isDirectory()) file = path.join(file, "index.html");
      const body = await fs.promises.readFile(file);
      const mime = MIME_TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
      const accepts = String(req.headers["accept-encoding"] || "");
      let encoded = body;
      let encoding = "";
      if (COMPRESSIBLE.test(mime) && accepts.includes("br")) {
        encoded = zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } });
        encoding = "br";
      } else if (COMPRESSIBLE.test(mime) && accepts.includes("gzip")) {
        encoded = zlib.gzipSync(body, { level: 6 });
        encoding = "gzip";
      }
      const headers = { "content-type": mime, "content-length": encoded.length, "cache-control": pathname === "/sw.js" ? "no-cache" : "public, max-age=0, must-revalidate", "accept-ranges": "bytes" };
      if (encoding) {
        headers["content-encoding"] = encoding;
        headers.vary = "accept-encoding";
      }
      served.push({ path: pathname, bytes: encoded.length, time: Date.now() });
      res.writeHead(200, headers);
      res.end(req.method === "HEAD" ? undefined : encoded);
    } catch {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
      res.end(req.method === "HEAD" ? undefined : "Not found");
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${address.port}`,
        setRoot(nextRoot) { root = path.resolve(nextRoot); },
        served,
        probes,
        async close() { await new Promise(done => server.close(done)); }
      });
    });
  });
}

const VITALS_INIT = () => {
  window.__storeNestPerf = { lcp: null, cls: 0, longTasks: [], events: [] };
  try {
    new PerformanceObserver(list => { for (const entry of list.getEntries()) window.__storeNestPerf.lcp = entry.startTime; })
      .observe({ type: "largest-contentful-paint", buffered: true });
  } catch {}
  try {
    new PerformanceObserver(list => { for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__storeNestPerf.cls += entry.value; })
      .observe({ type: "layout-shift", buffered: true });
  } catch {}
  try {
    new PerformanceObserver(list => { for (const entry of list.getEntries()) window.__storeNestPerf.longTasks.push({ startTime: entry.startTime, duration: entry.duration }); })
      .observe({ type: "longtask", buffered: true });
  } catch {}
  try {
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) if (entry.interactionId) window.__storeNestPerf.events.push({ duration: entry.duration, interactionId: entry.interactionId });
    }).observe({ type: "event", buffered: true, durationThreshold: 16 });
  } catch {}
};

function classify(url, origin) {
  let parsed;
  try { parsed = new URL(url); } catch { return { host: "other", path: "" }; }
  const host = parsed.hostname;
  return {
    host: parsed.origin === origin ? "same-origin" : host.includes("supabase") ? "supabase" : /(?:\.r2\.dev|\.r2\.cloudflarestorage\.com|cloudflarestorage)/i.test(host) ? "r2" : "other",
    path: parsed.pathname
  };
}

function attachNetworkMonitor(page, origin, blocked) {
  const requests = [];
  const responses = [];
  const failures = [];
  page.on("request", request => {
    const info = classify(request.url(), origin);
    requests.push({ method: request.method(), resourceType: request.resourceType(), host: info.host, path: info.path });
  });
  page.on("response", response => {
    const request = response.request();
    const info = classify(response.url(), origin);
    const headers = response.headers();
    responses.push({ method: request.method(), resourceType: request.resourceType(), host: info.host, path: info.path, status: response.status(), contentLength: Number(headers["content-length"] || 0) });
  });
  page.on("requestfailed", request => failures.push({ method: request.method(), resourceType: request.resourceType() }));
  return {
    requests, responses, failures, blocked,
    snapshot(fromRequest, fromResponse, fromFailure, fromBlocked) {
      const rs = requests.slice(fromRequest);
      const ps = responses.slice(fromResponse);
      const success = ps.filter(r => r.status >= 200 && r.status < 400);
      const sum = values => values.reduce((n, value) => n + value, 0);
      const byType = type => sum(success.filter(r => r.resourceType === type).map(r => r.contentLength));
      return {
        requests: rs.length,
        responses: ps.length,
        failedRequests: failures.length - fromFailure,
        blockedNonReadRequests: blocked.count - fromBlocked,
        supabaseRequests: rs.filter(r => r.host === "supabase").length,
        supabaseRestRequests: rs.filter(r => r.host === "supabase" && /\/rest\/v1\//.test(r.path)).length,
        r2ImageRequests: rs.filter(r => r.host === "r2" && r.resourceType === "image").length,
        imageRequests: rs.filter(r => r.resourceType === "image").length,
        contentLengthBytes: sum(success.map(r => r.contentLength)),
        supabaseContentLengthBytes: sum(success.filter(r => r.host === "supabase").map(r => r.contentLength)),
        r2ImageContentLengthBytes: sum(success.filter(r => r.host === "r2" && r.resourceType === "image").map(r => r.contentLength)),
        scriptContentLengthBytes: byType("script"),
        stylesheetContentLengthBytes: byType("stylesheet"),
        imageContentLengthBytes: byType("image")
      };
    },
    positions() { return [requests.length, responses.length, failures.length, blocked.count]; }
  };
}

function metricMap(response) {
  return new Map((response?.metrics || []).map(item => [item.name, item.value]));
}

async function cdpMetrics(cdp) {
  try { return metricMap(await cdp.send("Performance.getMetrics")); } catch { return new Map(); }
}

async function pageMetrics(page, cdp, readyMs, netSnapshot) {
  const browserMetrics = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    const entries = performance.getEntriesByType("resource");
    const fcp = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? null;
    const loadEnd = nav?.loadEventEnd || performance.now();
    const longTasks = window.__storeNestPerf?.longTasks || [];
    const tbt = longTasks.filter(task => task.startTime >= (fcp || 0) && task.startTime < loadEnd)
      .reduce((sum, task) => sum + Math.max(0, task.duration - 50), 0);
    const sumTransfer = list => list.reduce((sum, entry) => sum + (entry.transferSize || 0), 0);
    const sumDecoded = list => list.reduce((sum, entry) => sum + (entry.decodedBodySize || 0), 0);
    const sameOrigin = entries.filter(entry => {
      try { return new URL(entry.name).origin === location.origin; } catch { return false; }
    });
    const byInitiator = type => entries.filter(entry => entry.initiatorType === type);
    return {
      ttfbMs: nav ? Math.round(nav.responseStart) : null,
      serverWaitMs: nav ? Math.round(Math.max(0, nav.responseStart - nav.requestStart)) : null,
      dnsMs: nav ? Math.round(nav.domainLookupEnd - nav.domainLookupStart) : null,
      tcpMs: nav ? Math.round(nav.connectEnd - nav.connectStart) : null,
      tlsMs: nav && nav.secureConnectionStart ? Math.round(nav.connectEnd - nav.secureConnectionStart) : 0,
      redirectMs: nav ? Math.round(nav.redirectEnd - nav.redirectStart) : null,
      domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
      loadMs: nav ? Math.round(nav.loadEventEnd) : null,
      fcpMs: fcp == null ? null : Math.round(fcp),
      lcpMs: window.__storeNestPerf?.lcp == null ? null : Math.round(window.__storeNestPerf.lcp),
      cls: Number((window.__storeNestPerf?.cls || 0).toFixed(4)),
      tbtMs: Math.round(tbt),
      longTaskCount: longTasks.filter(task => task.startTime < loadEnd).length,
      longestTaskMs: Math.round(Math.max(0, ...longTasks.filter(task => task.startTime < loadEnd).map(task => task.duration))),
      menuEventDurationMs: window.__storeNestPerf?.events?.length ? Math.round(Math.max(...window.__storeNestPerf.events.map(event => event.duration))) : null,
      timingResourceCount: entries.length,
      timingTransferBytes: Math.round(sumTransfer(sameOrigin) + (nav?.transferSize || 0)),
      timingDecodedBytes: Math.round(sumDecoded(sameOrigin) + (nav?.decodedBodySize || 0)),
      timingScriptTransferBytes: Math.round(sumTransfer(byInitiator("script").filter(entry => {
        try { return new URL(entry.name).origin === location.origin; } catch { return false; }
      }))),
      timingImageTransferBytes: Math.round(sumTransfer(byInitiator("img").filter(entry => {
        try { return new URL(entry.name).origin === location.origin; } catch { return false; }
      }))),
      timingCacheHits: entries.filter(entry => entry.transferSize === 0 && entry.decodedBodySize > 0).length,
      serviceWorkerControlled: Boolean(navigator.serviceWorker?.controller),
      chatResourceStartedMs: (() => {
        const entry = entries.find(item => { try { return new URL(item.name).pathname === "/messaging-centre.js"; } catch { return false; } });
        return entry ? Math.round(entry.startTime) : null;
      })()
    };
  });
  const before = netSnapshot?.cdpBefore || new Map();
  const after = await cdpMetrics(cdp);
  const delta = name => {
    const a = before.get(name), b = after.get(name);
    return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) * 1000) : null;
  };
  return {
    ...browserMetrics,
    readyMs: readyMs == null ? null : Math.round(readyMs),
    scriptDurationMs: delta("ScriptDuration"),
    taskDurationMs: delta("TaskDuration"),
    ...(netSnapshot?.network || {})
  };
}

function makeContextOptions(profile) {
  return {
    viewport: profile.viewport,
    deviceScaleFactor: profile.dpr,
    isMobile: profile.mobile,
    hasTouch: profile.mobile,
    serviceWorkers: "allow"
  };
}

async function makePage(browser, profile, origin, blocked) {
  const context = await browser.newContext(makeContextOptions(profile));
  await context.route("**/*", async route => {
    const method = route.request().method().toUpperCase();
    if (method === "OPTIONS") return route.continue();
    if (method !== "GET" && method !== "HEAD") {
      blocked.count++;
      return route.abort("blockedbyclient");
    }
    return route.continue();
  });
  const page = await context.newPage();
  await page.addInitScript(VITALS_INIT);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false, latency: profile.latencyMs, downloadThroughput: profile.downloadBps,
    uploadThroughput: profile.uploadBps, connectionType: profile.connectionType
  });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: profile.cpuRate });
  await cdp.send("Performance.enable").catch(() => {});
  const monitor = attachNetworkMonitor(page, origin, blocked);
  return { context, page, cdp, monitor };
}

async function waitForHomeReady(page) {
  try {
    await page.waitForFunction(() => {
      const search = document.querySelector("#storeSearchInput");
      const menu = document.querySelector("#menuToggle");
      const category = document.querySelector("#marketplaceCategoryGrid [data-market-category]");
      return Boolean(search && menu && category && !search.disabled && !menu.disabled && search.getClientRects().length && category.getClientRects().length);
    }, null, { timeout: 60000 });
    return await page.evaluate(() => performance.now());
  } catch { return null; }
}

async function waitForDocumentReady(page, selector) {
  if (!selector) return null;
  try {
    if (selector === "__storefront__") {
      await page.waitForFunction(() => {
        const main = document.querySelector("#main");
        return Boolean(main && main.textContent.trim().length > 10 && !/loading storefront/i.test(main.textContent));
      }, null, { timeout: 60000 });
      return await page.evaluate(() => performance.now());
    }
    await page.locator(selector).waitFor({ state: "visible", timeout: 45000 });
    return await page.evaluate(() => performance.now());
  } catch { return null; }
}

async function measureNavigation(page, cdp, monitor, origin, server, url, readySelector) {
  const positions = monitor.positions();
  const serverStart = server.served.length;
  const cdpBefore = await cdpMetrics(cdp);
  try { await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 }); } catch {}
  try { await page.waitForLoadState({ state: "load", timeout: 90000 }); } catch {}
  const readyMs = readySelector === "__home__" ? await waitForHomeReady(page) : await waitForDocumentReady(page, readySelector);
  await page.waitForTimeout(150);
  const network = monitor.snapshot(...positions);
  const metrics = await pageMetrics(page, cdp, readyMs, { network, cdpBefore });
  metrics.sameOriginServerRequests = server.served.length - serverStart;
  metrics.sameOriginServerBodyBytes = server.served.slice(serverStart).reduce((sum, item) => sum + item.bytes, 0);
  return metrics;
}

async function measureSample(browser, variant, root, profile, run) {
  const server = await createStaticServer(root);
  const origin = server.baseUrl;
  const blocked = { count: 0 };
  const { context, page, cdp, monitor } = await makePage(browser, profile, origin, blocked);
  const home = `${origin}/`;
  const result = { variant, profile: profile.name, run };
  let readyPerf = null;
  try {
    result.cold = await measureNavigation(page, cdp, monitor, origin, server, home, "__home__");
    readyPerf = result.cold.readyMs;

    const menu = page.locator("#menuToggle");
    if (await menu.count()) {
      const start = await page.evaluate(() => performance.now());
      try {
        await menu.click({ timeout: 10000 });
        await page.locator("#siteMenu").waitFor({ state: "visible", timeout: 10000 });
        result.menuOpenMs = Math.round(await page.evaluate(startAt => performance.now() - startAt, start));
        await menu.click({ timeout: 5000 });
      } catch { result.menuOpenMs = null; }
    }

    if (run === 1) {
      const chat = page.locator("#storenestChatLauncher");
      try {
        await chat.waitFor({ state: "visible", timeout: 15000 });
        result.chatLoadedBeforeIntent = await page.evaluate(() => performance.getEntriesByType("resource").some(entry => {
          try { return new URL(entry.name).pathname === "/messaging-centre.js"; } catch { return false; }
        }));
        const start = await page.evaluate(() => performance.now());
        await chat.click({ timeout: 10000 });
        await page.getByRole("heading", { name: /messages/i }).first().waitFor({ state: "visible", timeout: 12000 });
        result.chatOpenMs = Math.round(await page.evaluate(startAt => performance.now() - startAt, start));
      } catch {
        result.chatOpenMs = null;
        result.chatLoadedBeforeIntent = null;
      }

      try {
        await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: 30000 });
        result.serviceWorkerInstallMs = Math.round(await page.evaluate(() => performance.now()));
      } catch { result.serviceWorkerInstallMs = null; }
    } else {
      try {
        await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: 20000 });
      } catch {}
    }

    result.serviceWorkerControlledBeforeReturn = await page.evaluate(() => Boolean(navigator.serviceWorker?.controller));
    result.returning = await measureNavigation(page, cdp, monitor, origin, server, home, "__home__");
    result.startupReadyMs = readyPerf ?? null;
    if (run > 1) return result;

    result.routes = {};
    for (const route of [
      { name: "basket", path: "/basket.html", selector: "#basketContents" },
      { name: "customerAccount", path: "/customer-account.html", selector: "#signInPanel" },
      { name: "ownerAccountStart", path: "/business-owner.html", selector: '#accountPanel [data-view="start"]' }
    ]) {
      result.routes[route.name] = await measureNavigation(page, cdp, monitor, origin, server, `${origin}${route.path}`, route.selector);
    }

    await page.goto(home, { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
    await waitForHomeReady(page);
    const category = page.locator("#marketplaceCategoryGrid [data-market-category]").first();
    try {
      const categoryPositions = monitor.positions();
      const categoryServerStart = server.served.length;
      const startedAt = await page.evaluate(() => performance.now());
      await category.click({ timeout: 10000 });
      await page.locator("#searchResults").waitFor({ state: "visible", timeout: 15000 });
      result.categoryPanelOpenMs = Math.round(await page.evaluate(startAt => performance.now() - startAt, startedAt));
      const businessLink = page.locator('#searchResults a[data-business-slug]').first();
      try {
        await businessLink.waitFor({ state: "visible", timeout: 10000 });
        result.categoryDataReadyMs = Math.round(await page.evaluate(startAt => performance.now() - startAt, startedAt));
      } catch { result.categoryDataReadyMs = null; }
      result.publicStorefrontAvailable = (await businessLink.count()) > 0;
      await page.waitForTimeout(300);
      result.categoryBrowse = monitor.snapshot(...categoryPositions);
      result.categoryBrowse.sameOriginServerRequests = server.served.length - categoryServerStart;
      result.categoryBrowse.sameOriginServerBodyBytes = server.served.slice(categoryServerStart).reduce((sum, item) => sum + item.bytes, 0);
      if (result.publicStorefrontAvailable) {
        const href = await businessLink.getAttribute("href");
        if (href) result.storefront = await measureNavigation(page, cdp, monitor, origin, server, new URL(href, origin).href, "__storefront__");
      }
    } catch {
      result.categoryPanelOpenMs = null;
      result.categoryDataReadyMs = null;
      result.publicStorefrontAvailable = false;
    }

    await cdp.send("Network.emulateNetworkConditions", {
      offline: true, latency: profile.latencyMs, downloadThroughput: profile.downloadBps,
      uploadThroughput: profile.uploadBps, connectionType: profile.connectionType
    });
    try {
      await page.goto(home, { waitUntil: "domcontentloaded", timeout: 30000 });
      result.offlineShellAvailable = Boolean(await page.locator("#storeSearchInput").isVisible({ timeout: 10000 }));
    } catch { result.offlineShellAvailable = false; }
  } finally {
    await context.close();
    await server.close();
  }
  result.startupReadyMs = readyPerf ?? null;
  return result;
}

async function runSaveDataCheck(browser, root) {
  const server = await createStaticServer(root);
  const origin = server.baseUrl;
  const blocked = { count: 0 };
  const profile = PROFILES.find(item => item.name === "mobile-4g");
  const context = await browser.newContext({ ...makeContextOptions(profile), serviceWorkers: "block" });
  await context.addInitScript(() => {
    try { Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true, effectiveType: "4g", rtt: 50, downlink: 5 } }); } catch {}
  });
  await context.route("**/*", async route => {
    const method = route.request().method().toUpperCase();
    if (method === "OPTIONS") return route.continue();
    if (method !== "GET" && method !== "HEAD") { blocked.count++; return route.abort("blockedbyclient"); }
    return route.continue();
  });
  const page = await context.newPage();
  await page.goto(origin, { waitUntil: "load", timeout: 60000 }).catch(() => {});
  await waitForHomeReady(page);
  const before = await page.evaluate(() => performance.getEntriesByType("resource").filter(entry => {
    try { return new URL(entry.name).hostname.includes("supabase") && entry.name.includes("performance-probe"); } catch { return false; }
  }).length);
  const probeSetup = await page.evaluate(() => {
    const root = document.getElementById("recentBusinessGrid");
    if (!root) return { inserted: false, saveData: Boolean(navigator.connection?.saveData) };
    const link = document.createElement("a");
    link.href = "/storefront.html?slug=performance-probe";
    link.dataset.businessSlug = "performance-probe";
    link.textContent = "Performance probe";
    root.append(link);
    link.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    return { inserted: true, saveData: Boolean(navigator.connection?.saveData) };
  });
  await page.waitForTimeout(700);
  const after = await page.evaluate(() => performance.getEntriesByType("resource").filter(entry => {
    try { const url = new URL(entry.name); return url.hostname.includes("supabase") && url.href.includes("performance-probe"); } catch { return false; }
  }).length);
  await context.close();
  await server.close();
  return { saveDataEnabled: probeSetup.saveData, probeInserted: probeSetup.inserted, existingProbeRequests: before, prefetchProbeRequests: after, prefetchSuppressed: probeSetup.saveData && probeSetup.inserted && after === 0, blockedNonReadRequests: blocked.count };
}

async function verifyServiceWorkerUpdate(browser, baselineRoot, optimizedRoot) {
  const server = await createStaticServer(baselineRoot);
  const origin = server.baseUrl;
  const blocked = { count: 0 };
  const profile = PROFILES.find(item => item.name === "desktop-broadband");
  const { context, page, cdp } = await makePage(browser, profile, origin, blocked);
  const result = { started: true };
  try {
    await page.goto(origin, { waitUntil: "load", timeout: 90000 });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: 120000 });
    result.oldCachePresent = await page.evaluate(async () => (await caches.keys()).includes("storenest-shell-v71"));
    await page.evaluate(() => caches.open("perf-test-preserve-cache"));
    server.setRoot(optimizedRoot);
    result.registrationUpdateCompleted = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) return false;
      let timer;
      const completed = await Promise.race([
        registration.update().then(() => true, () => false),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), 10000); })
      ]);
      clearTimeout(timer);
      return completed;
    });
    try {
      await page.waitForFunction(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        return Boolean(registration && !registration.installing && !registration.waiting);
      }, null, { timeout: 20000 });
      result.registrationSettled = true;
    } catch { result.registrationSettled = false; }
    result.workerTransition = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return {
        activeState: registration?.active?.state || null,
        controllerMatchesActive: Boolean(registration?.active && navigator.serviceWorker.controller === registration.active),
        waitingState: registration?.waiting?.state || null,
        installingState: registration?.installing?.state || null
      };
    });
    result.publicCacheProbe = await page.evaluate(async () => {
      const url = new URL("/public-cache-probe.js", location.origin).href;
      const controller = new AbortController();
      let timer;
      const requestCompleted = await Promise.race([
        fetch(url, { cache: "reload", signal: controller.signal }).then(() => true, () => false),
        new Promise(resolve => { timer = setTimeout(() => { controller.abort(); resolve(false); }, 3000); })
      ]);
      clearTimeout(timer);
      const cache = await caches.open("storenest-shell-v73");
      return { requestCompleted, cachedByNewWorker: Boolean(await cache.match(url)) };
    });
    result.newWorkerHandlesPublicCacheProbe = result.publicCacheProbe.cachedByNewWorker;
    result.cacheKeysAfterUpdate = await page.evaluate(async () => caches.keys());
    result.newCachePresent = result.cacheKeysAfterUpdate.includes("storenest-shell-v73");
    result.oldShellRemoved = !result.cacheKeysAfterUpdate.includes("storenest-shell-v71");
    result.unrelatedCachePreserved = await page.evaluate(async () => (await caches.keys()).includes("perf-test-preserve-cache"));

    const probeCountsBefore = Object.fromEntries(["api", "private", "noStore", "authorized"].map(key => [key, server.probes[key]]));
    result.cacheSafetyResponses = await page.evaluate(async () => {
      const urls = ["/api/perf-probe.js", "/private-probe.js", "/no-store-probe.js"];
      for (const url of urls) {
        await (await fetch(url, { cache: "reload" })).text();
        await (await fetch(url, { cache: "reload" })).text();
      }
      for (let i = 0; i < 2; i++) await (await fetch("/authorized-probe.js", { cache: "reload", headers: { Authorization: "Bearer perf-test-only" } })).text();
      const cache = await caches.open("storenest-shell-v73");
      const paths = ["/api/perf-probe.js", "/private-probe.js", "/no-store-probe.js", "/authorized-probe.js", "/public-cache-probe.js"];
      const cached = {};
      for (const item of paths) cached[item] = Boolean(await cache.match(new URL(item, location.origin).href));
      return cached;
    });
    result.probeRequests = Object.fromEntries(Object.keys(probeCountsBefore).map(key => [key, server.probes[key] - probeCountsBefore[key]]));
    result.cacheSafetyPassed = Object.values(result.probeRequests).every(count => count === 2) &&
      ["/api/perf-probe.js", "/private-probe.js", "/no-store-probe.js", "/authorized-probe.js"].every(path => !result.cacheSafetyResponses[path]) &&
      result.cacheSafetyResponses["/public-cache-probe.js"] === true;

    await cdp.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 30000 });
    result.offlineHomeAvailable = await page.locator("#storeSearchInput").isVisible({ timeout: 10000 });
  } catch (error) {
    result.error = String(error.message || error).slice(0, 300);
    result.cacheKeysOnFailure = await page.evaluate(async () => caches.keys()).catch(() => []);
  } finally {
    await context.close();
    await server.close();
  }
  return result;
}

function percentile(values, percentileValue) {
  if (!values.length) return null;
  const sorted = [...values].filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * percentileValue;
  const low = Math.floor(index), high = Math.ceil(index);
  return Math.round(sorted[low] + (sorted[high] - sorted[low]) * (index - low));
}

function summarize(samples, getter) {
  const values = samples.map(getter).filter(Number.isFinite);
  if (!values.length) return { n: 0, median: null, p25: null, p75: null, min: null, max: null };
  return { n: values.length, median: percentile(values, 0.5), p25: percentile(values, 0.25), p75: percentile(values, 0.75), min: Math.min(...values), max: Math.max(...values) };
}

function summarizeRuns(runs, field) {
  return Object.fromEntries(["ttfbMs", "serverWaitMs", "dnsMs", "tcpMs", "tlsMs", "redirectMs", "domContentLoadedMs", "loadMs", "fcpMs", "lcpMs", "cls", "tbtMs", "longTaskCount", "longestTaskMs", "readyMs", "scriptDurationMs", "taskDurationMs", "timingTransferBytes", "timingCacheHits", "requests", "contentLengthBytes", "scriptContentLengthBytes", "stylesheetContentLengthBytes", "imageContentLengthBytes", "supabaseRequests", "supabaseRestRequests", "supabaseContentLengthBytes", "r2ImageRequests", "r2ImageContentLengthBytes", "failedRequests"].map(key => [key, summarize(runs, run => run[field]?.[key])]));
}

function markdownReport(data) {
  const lines = [
    "# StoreNest performance comparison",
    "",
    `- Baseline: \`${data.metadata.baselineCommit}\` (original implementation).`,
    `- Optimized: \`${data.metadata.optimizedCommit}\` (current feature branch source).`,
    `- Runs: ${data.metadata.runsPerProfile} per build and condition; anonymous, clean contexts.`,
    `- Lab: Chromium on a GitHub-hosted Linux runner; both versions served from identical local Brotli-capable static servers. External public GETs are measured; every non-GET/HEAD request is aborted. This is not a Vercel edge or South African handset test.`,
    "- `menuOpenMs` and `chatOpenMs` are single scripted interaction latencies, not INP. CLS/LCP are lab observations. Network transfer combines same-origin Resource Timing with visible response Content-Length values for other origins.",
    "",
    "## Cold and returning startup medians",
    "",
    "| Condition | Version | Cold ready ms | Cold LCP ms | Cold CLS | Cold TBT ms | Cold requests | Cold bytes | Returning ready ms | Returning LCP ms | Returning requests | Returning bytes |",
    "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|"
  ];
  for (const profile of PROFILES) {
    for (const variant of ["baseline", "optimized"]) {
      const group = data.summary[profile.name]?.[variant];
      if (!group) continue;
      const fmt = value => value?.median == null ? "n/a" : String(value.median);
      lines.push(`| ${profile.name} | ${variant} | ${fmt(group.cold.readyMs)} | ${fmt(group.cold.lcpMs)} | ${fmt(group.cold.cls)} | ${fmt(group.cold.tbtMs)} | ${fmt(group.cold.requests)} | ${fmt(group.cold.contentLengthBytes)} | ${fmt(group.returning.readyMs)} | ${fmt(group.returning.lcpMs)} | ${fmt(group.returning.requests)} | ${fmt(group.returning.contentLengthBytes)} |`);
    }
  }
  lines.push("", "## Cross-version comparison", "", "| Condition | Scenario | Ready time saved | Transfer bytes reduced |", "|---|---|---:|---:|");
  for (const profile of PROFILES) {
    const base = data.summary[profile.name]?.baseline;
    const opt = data.summary[profile.name]?.optimized;
    if (!base || !opt) continue;
    for (const field of ["cold", "returning"]) {
      const improvement = (a, b) => a?.median > 0 && b?.median != null ? `${((1 - b.median / a.median) * 100).toFixed(1)}%` : "n/a";
      lines.push(`| ${profile.name} | ${field} | ${improvement(base[field].readyMs, opt[field].readyMs)} | ${improvement(base[field].contentLengthBytes, opt[field].contentLengthBytes)} |`);
    }
  }
  lines.push("", "## Navigation and feature checks", "", "Route and interaction medians are in the JSON artifact. Authenticated orders/bookings are not exercised because no isolated test account was provided. No checkout, order, booking, or payment submission is performed.", "", "## Service worker verification", "", `\`${JSON.stringify(data.serviceWorkerUpdate)}\``, "", "## Save Data check", "", `\`${JSON.stringify(data.saveDataCheck)}\``, "");
  return lines.join("\n");
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const samples = [];
  try {
    for (const profile of PROFILES) {
      for (const [variant, root] of [["baseline", BASELINE_DIR], ["optimized", OPTIMIZED_DIR]]) {
        for (let run = 1; run <= RUNS; run++) samples.push(await measureSample(browser, variant, root, profile, run));
      }
    }
    const optimizedSaveData = await runSaveDataCheck(browser, OPTIMIZED_DIR);
    const serviceWorkerUpdate = await verifyServiceWorkerUpdate(browser, BASELINE_DIR, OPTIMIZED_DIR);
    const summary = {};
    for (const profile of PROFILES) {
      summary[profile.name] = {};
      for (const variant of ["baseline", "optimized"]) {
        const group = samples.filter(sample => sample.profile === profile.name && sample.variant === variant);
        summary[profile.name][variant] = {
          cold: summarizeRuns(group, "cold"),
          returning: summarizeRuns(group, "returning"),
          menuOpenMs: summarize(group, sample => sample.menuOpenMs),
          chatOpenMs: summarize(group, sample => sample.chatOpenMs),
          chatLoadedBeforeIntentRuns: group.filter(sample => sample.chatLoadedBeforeIntent).length,
          serviceWorkerInstallMs: summarize(group, sample => sample.serviceWorkerInstallMs),
          basket: summarize(group, sample => sample.routes?.basket?.loadMs),
          customerAccount: summarize(group, sample => sample.routes?.customerAccount?.loadMs),
          ownerAccountStart: summarize(group, sample => sample.routes?.ownerAccountStart?.loadMs),
          storefront: summarize(group, sample => sample.storefront?.loadMs),
          categoryPanelOpenMs: summarize(group, sample => sample.categoryPanelOpenMs),
          categoryDataReadyMs: summarize(group, sample => sample.categoryDataReadyMs),
          categorySupabaseRequests: summarize(group, sample => sample.categoryBrowse?.supabaseRestRequests),
          categoryR2Images: summarize(group, sample => sample.categoryBrowse?.r2ImageRequests),
          offlineShellSuccesses: group.filter(sample => sample.offlineShellAvailable).length,
          storefrontRunsAvailable: group.filter(sample => sample.publicStorefrontAvailable).length
        };
      }
    }
    const data = {
      metadata: {
        generatedAt: new Date().toISOString(), baselineCommit: process.env.STORENEST_BASELINE_SHA || "a869ba25e5e61d8b325894f8f1977b0d567cd59c",
        optimizedCommit: process.env.GITHUB_SHA || "local-optimized-tree", runsPerProfile: RUNS,
        conditions: PROFILES.map(({ name, latencyMs, downloadBps, uploadBps, cpuRate, viewport }) => ({ name, latencyMs, downloadBps, uploadBps, cpuRate, viewport }))
      },
      summary, samples, serviceWorkerUpdate, saveDataCheck: optimizedSaveData
    };
    fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
    fs.writeFileSync(OUTPUT, JSON.stringify(data, null, 2));
    fs.writeFileSync(REPORT, markdownReport(data));
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdownReport(data) + "\n");
    console.log(JSON.stringify({ output: OUTPUT, report: REPORT, samples: samples.length, serviceWorkerUpdate, saveDataCheck: optimizedSaveData }, null, 2));
    if (!serviceWorkerUpdate.registrationUpdateCompleted || !serviceWorkerUpdate.registrationSettled || !serviceWorkerUpdate.newWorkerHandlesPublicCacheProbe ||
      !serviceWorkerUpdate.oldShellRemoved || !serviceWorkerUpdate.newCachePresent || !serviceWorkerUpdate.cacheSafetyPassed ||
      !serviceWorkerUpdate.offlineHomeAvailable || !optimizedSaveData.prefetchSuppressed) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
