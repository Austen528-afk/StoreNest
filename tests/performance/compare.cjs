"use strict";

const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const zlib = require("node:zlib");

const playwrightModule = process.env.STORENEST_PLAYWRIGHT_MODULE || "playwright";
const { chromium } = require(playwrightModule);

const sourceDirs = process.argv.slice(2).filter(Boolean).map(value => path.resolve(value));
const BASELINE_DIR = sourceDirs[0] || path.resolve("");
const PREVIOUS_DIR = sourceDirs.length === 2 ? null : (sourceDirs.length >= 3 ? sourceDirs[1] : null);
const PHASE2_DIR = sourceDirs.length >= 4 ? sourceDirs[2] : null;
const OPTIMIZED_DIR = sourceDirs.length >= 4 ? sourceDirs[3] : (sourceDirs[2] || sourceDirs[1] || path.resolve(""));
const VERSIONS = [
  { name: "baseline", root: BASELINE_DIR },
  ...(PREVIOUS_DIR ? [{ name: "previous", root: PREVIOUS_DIR }] : []),
  ...(PHASE2_DIR ? [{ name: "phase2", root: PHASE2_DIR }] : []),
  { name: "phase3", root: OPTIMIZED_DIR }
];
const requestedRuns = Number(process.env.STORENEST_PERF_RUNS || 5);
const RUNS = Number.isFinite(requestedRuns) ? Math.max(1, requestedRuns) : 5;
const OUTPUT = path.resolve(process.env.STORENEST_PERF_OUTPUT || "performance-results.json");
const REPORT = path.resolve(process.env.STORENEST_PERF_REPORT || "performance-report.md");

if (VERSIONS.some(version => !fs.existsSync(path.join(version.root, "index.html")))) {
  throw new Error("Pass the original baseline, optional previous optimization, optional Phase 2 reference, and Phase 3 source directories.");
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
const PUBLIC_READ_ONLY_RPCS = new Set([
  "search_storenest_businesses",
  "browse_storenest_category",
  "latest_storenest_category_items"
]);

function isApprovedPublicReadRpc(request) {
  if (request.method().toUpperCase() !== "POST") return false;
  let url;
  try { url = new URL(request.url()); } catch { return false; }
  if (!/(?:^|\.)supabase\.(?:co|in)$/i.test(url.hostname)) return false;
  const match = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z0-9_]+)$/i);
  return Boolean(match && PUBLIC_READ_ONLY_RPCS.has(match[1]));
}

function createStaticServer(initialRoot) {
  let root = path.resolve(initialRoot);
  const served = [];
  const probes = { api: 0, private: 0, noStore: 0, authorized: 0, publicCache: 0 };
  const overrides = new Map();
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
    if (overrides.has(pathname)) {
      const override = overrides.get(pathname);
      const body = Buffer.from(override.body || "fixture response");
      res.writeHead(override.status || 200, {
        "content-type": override.contentType || "text/javascript; charset=utf-8",
        "content-length": body.length,
        "cache-control": override.cacheControl || "no-store"
      });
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
        setResponseOverride(pathname, override) { overrides.set(pathname, override); },
        clearResponseOverride(pathname) { overrides.delete(pathname); },
        served,
        probes,
        async close() { await new Promise(done => server.close(done)); }
      });
    });
  });
}

const VITALS_INIT = () => {
  window.__storeNestPerf = { lcp: null, cls: 0, longTasks: [], events: [] };
  window.__storeNestImageUrlAvailable = new WeakMap();
  const imageSelector = "#main .catalog-area .card .art img";
  const trackImage = image => {
    if (!image?.matches?.(imageSelector) || window.__storeNestImageUrlAvailable.has(image)) return;
    if (image.getAttribute("src") || image.getAttribute("srcset")) window.__storeNestImageUrlAvailable.set(image, performance.now());
  };
  const trackNode = node => {
    if (node?.nodeType !== 1) return;
    trackImage(node);
    node.querySelectorAll?.(imageSelector).forEach(trackImage);
  };
  try {
    new MutationObserver(records => {
      for (const record of records) {
        if (record.type === "attributes") trackImage(record.target);
        else for (const node of record.addedNodes) trackNode(node);
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["src", "srcset"] });
  } catch {}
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
    snapshot(fromRequest, fromResponse, fromFailure, fromBlocked, fromAllowedReadRpc = 0) {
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
        allowedPublicReadOnlyRpcRequests: (blocked.allowedPublicReadOnlyRpcRequests || 0) - (fromAllowedReadRpc || 0),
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
    positions() { return [requests.length, responses.length, failures.length, blocked.count, blocked.allowedPublicReadOnlyRpcRequests || 0]; }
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
      domContentLoadedMs: nav?.domContentLoadedEventEnd ? Math.round(nav.domContentLoadedEventEnd) : null,
      loadMs: nav?.loadEventEnd ? Math.round(nav.loadEventEnd) : null,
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

async function makePage(browser, profile, origin, blocked, options = {}) {
  blocked.allowedPublicReadOnlyRpcRequests ||= 0;
  const contextOptions = makeContextOptions(profile);
  if (options.blockServiceWorker) contextOptions.serviceWorkers = "block";
  const context = await browser.newContext(contextOptions);
  if (!options.preserveHttpCache) {
    await context.route("**/*", async route => {
      const method = route.request().method().toUpperCase();
      if (method === "OPTIONS") return route.continue();
      if (isApprovedPublicReadRpc(route.request())) {
        blocked.allowedPublicReadOnlyRpcRequests++;
        return route.continue();
      }
      if (method !== "GET" && method !== "HEAD") {
        blocked.count++;
        return route.abort("blockedbyclient");
      }
      return route.continue();
    });
  }
  const page = await context.newPage();
  await page.addInitScript(VITALS_INIT);
  await page.addInitScript(({ effectiveType }) => {
    try {
      Object.defineProperty(navigator, "connection", {
        configurable: true,
        value: { effectiveType, saveData: false, rtt: effectiveType === "3g" ? 400 : 70, downlink: effectiveType === "3g" ? 0.4 : 10 }
      });
    } catch {}
  }, { effectiveType: profile.name === "mobile-slow-3g" ? "3g" : "4g" });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: !options.preserveHttpCache });
  if (options.preserveHttpCache) {
    cdp.on("Fetch.requestPaused", async event => {
      const method = String(event.request.method || "GET").toUpperCase();
      const request = { method: () => method, url: () => event.request.url };
      if (method === "OPTIONS" || method === "GET" || method === "HEAD") {
        await cdp.send("Fetch.continueRequest", { requestId: event.requestId }).catch(() => {});
      } else if (isApprovedPublicReadRpc(request)) {
        blocked.allowedPublicReadOnlyRpcRequests++;
        await cdp.send("Fetch.continueRequest", { requestId: event.requestId }).catch(() => {});
      } else {
        blocked.count++;
        await cdp.send("Fetch.failRequest", { requestId: event.requestId, errorReason: "BlockedByClient" }).catch(() => {});
      }
    });
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
  }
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
    }, null, { timeout: 30000 });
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
      }, null, { timeout: 25000 });
      return await page.evaluate(() => performance.now());
    }
    await page.locator(selector).waitFor({ state: "visible", timeout: 15000 });
    return await page.evaluate(() => performance.now());
  } catch { return null; }
}

async function measureNavigation(page, cdp, monitor, origin, server, url, readySelector) {
  const positions = monitor.positions();
  const serverStart = server.served.length;
  const cdpBefore = await cdpMetrics(cdp);
  let committed = false;
  let navigationError = null;
  try {
    await page.goto(url, { waitUntil: "commit", timeout: 15000 });
    committed = true;
  } catch (error) { navigationError = String(error.message || error).slice(0, 240); }
  const readyMs = committed
    ? readySelector === "__home__" ? await waitForHomeReady(page) : await waitForDocumentReady(page, readySelector)
    : null;
  await Promise.race([page.waitForLoadState("load").catch(() => {}), page.waitForTimeout(400)]);
  const network = monitor.snapshot(...positions);
  const metrics = await pageMetrics(page, cdp, readyMs, { network, cdpBefore });
  metrics.navigationCommitted = committed;
  metrics.navigationError = navigationError;
  metrics.sameOriginServerRequests = server.served.length - serverStart;
  metrics.sameOriginServerBodyBytes = server.served.slice(serverStart).reduce((sum, item) => sum + item.bytes, 0);
  return metrics;
}

async function measureChatOpen(page, launcher, monitor, fieldPrefix) {
  const positions = monitor.positions();
  const start = await page.evaluate(() => performance.now());
  await launcher.click({ timeout: 10000 });
  await page.waitForFunction(() => {
    const button = document.getElementById("storenestChatLauncher");
    const overlay = document.getElementById("storenestChatCentre");
    const buttonAcknowledged = button && button.getAttribute("aria-busy") === "true" && button.dataset.loading === "true";
    const centreVisible = overlay && !overlay.hidden && overlay.querySelector(".sn-message-list");
    return Boolean(buttonAcknowledged || centreVisible);
  }, null, { timeout: 10000 });
  const ack = await page.evaluate(startAt => performance.now() - startAt, start);
  let usable = null;
  let error = null;
  try {
    await page.waitForFunction(() => {
      const list = document.querySelector("#storenestChatCentre .sn-message-list");
      return Boolean(list && !/Loading your conversations/i.test(list.textContent || ""));
    }, null, { timeout: 20000 });
    usable = await page.evaluate(startAt => performance.now() - startAt, start);
    error = await page.evaluate(() => /Could not load your inbox/i.test(document.querySelector("#storenestChatCentre .sn-message-list")?.textContent || ""));
  } catch {}
  const network = monitor.snapshot(...positions);
  return {
    [`${fieldPrefix}UiAckMs`]: Math.round(ack),
    [`${fieldPrefix}UsableMs`]: usable == null ? null : Math.round(usable),
    [`${fieldPrefix}LoadError`]: error,
    [`${fieldPrefix}Requests`]: network.requests,
    [`${fieldPrefix}TransferredBytes`]: network.contentLengthBytes
  };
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

    const chat = page.locator("#storenestChatLauncher");
    try {
      await chat.waitFor({ state: "visible", timeout: 15000 });
      result.chatLoadedBeforeIntent = await page.evaluate(() => performance.getEntriesByType("resource").some(entry => {
        try { return new URL(entry.name).pathname === "/messaging-centre.js"; } catch { return false; }
      }));
      const firstOpen = await measureChatOpen(page, chat, monitor, "chatFirstOpen");
      Object.assign(result, firstOpen);
      result.chatOpenMs = firstOpen.chatFirstOpenUiAckMs;
      await page.locator("#storenestChatCentre .sn-message-close").click({ timeout: 5000 });
      await page.locator("#storenestChatCentre").waitFor({ state: "hidden", timeout: 5000 });
      Object.assign(result, await measureChatOpen(page, chat, monitor, "chatSecondOpen"));
    } catch {
      result.chatOpenMs = null;
      result.chatLoadedBeforeIntent = null;
      result.chatFirstOpenUiAckMs ??= null;
      result.chatFirstOpenUsableMs ??= null;
      result.chatSecondOpenUiAckMs ??= null;
      result.chatSecondOpenUsableMs ??= null;
    }

    if (run === 1) {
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
    const checkMarketplaceJourneys = run === 1 || variant === "phase2" || variant === "phase3";
    if (!checkMarketplaceJourneys) return result;

    result.routes = {};
    for (const route of [
      { name: "basket", path: "/basket.html", selector: "#basketContents" },
      { name: "customerAccount", path: "/customer-account.html", selector: "#signInPanel" },
      { name: "ownerAccountStart", path: "/business-owner.html", selector: '#accountPanel [data-view="start"]' }
    ]) {
      result.routes[route.name] = await measureNavigation(page, cdp, monitor, origin, server, `${origin}${route.path}`, route.selector);
    }

    await measureNavigation(page, cdp, monitor, origin, server, home, "__home__");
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
      result.categoryFirstProductImageReadyMs = null;
      try {
        const categoryImage = page.locator("#searchResults .market-item-image img").first();
        await categoryImage.waitFor({ state: "visible", timeout: 7000 });
        await page.waitForFunction(() => {
          const image = document.querySelector("#searchResults .market-item-image img");
          return Boolean(image && image.complete && image.naturalWidth > 0);
        }, null, { timeout: 12000 });
        result.categoryFirstProductImageReadyMs = Math.round(await page.evaluate(() => performance.now()));
      } catch {}
      await page.waitForTimeout(300);
      result.categoryBrowse = monitor.snapshot(...categoryPositions);
      result.categoryBrowse.sameOriginServerRequests = server.served.length - categoryServerStart;
      result.categoryBrowse.sameOriginServerBodyBytes = server.served.slice(categoryServerStart).reduce((sum, item) => sum + item.bytes, 0);
      let storefrontUrl = null;
      if (result.publicStorefrontAvailable) {
        const href = await businessLink.getAttribute("href");
        if (href) storefrontUrl = new URL(href, origin).href;
      }

      // Use a real category result as the search seed, then verify the same public business slug is returned.
      result.searchResponseMs = null;
      result.searchFunctional = false;
      result.searchMatchesSeed = null;
      result.searchResultState = "unavailable";
      try {
        const searchSeed = result.publicStorefrontAvailable
          ? (await businessLink.locator("strong").textContent())?.trim()
          : "";
        if (searchSeed) {
          const expectedSlug = await businessLink.getAttribute("data-business-slug");
          const searchPositions = monitor.positions();
          const searchStarted = await page.evaluate(() => performance.now());
          await page.locator("#storeSearchInput").fill(searchSeed);
          await page.locator("#storeSearchForm").evaluate(form => form.requestSubmit());
          await page.waitForFunction(() => {
            const text = document.querySelector("#searchResults")?.textContent || "";
            return /business(?:es)? found for|Search could not load/i.test(text);
          }, null, { timeout: 20000 });
          result.searchResponseMs = Math.round(await page.evaluate(startAt => performance.now() - startAt, searchStarted));
          const searchCheck = await page.evaluate(expected => {
            const root = document.querySelector("#searchResults");
            const text = root?.textContent || "";
            const matchedSlug = [...(root?.querySelectorAll("a[data-business-slug]") || [])]
              .some(link => link.getAttribute("data-business-slug") === expected);
            return {
              completed: /business(?:es)? found for/i.test(text),
              matchedSlug,
              state: /Search could not load/i.test(text) ? "error"
                : /No published businesses match/i.test(text) ? "no-match"
                  : matchedSlug ? "matching-result" : "other-results"
            };
          }, expectedSlug);
          result.searchFunctional = searchCheck.completed && searchCheck.matchedSlug;
          result.searchMatchesSeed = searchCheck.matchedSlug;
          result.searchResultState = searchCheck.state;
          result.searchRequests = monitor.snapshot(...searchPositions);
          await page.locator("#storeSearchInput").fill("");
        }
      } catch (error) {
        result.searchFunctional = false;
        result.searchResultState = "error";
        result.searchError = String(error.message || error).slice(0, 240);
      }

      if (result.publicStorefrontAvailable) {
        if (storefrontUrl) {
          const storefrontPositions = monitor.positions();
          result.storefront = await measureNavigation(page, cdp, monitor, origin, server, storefrontUrl, "__storefront__");
          result.storefrontFirstListingReadyMs = null;
          result.storefrontFirstProductImageReadyMs = null;
          result.storefrontFirstProductImageStages = null;
          try {
            await page.waitForFunction(() => Boolean(document.querySelector("#main .catalog-area .card")), null, { timeout: 15000 });
            result.storefrontFirstListingReadyMs = Math.round(await page.evaluate(() => performance.now()));
          } catch {}
          try {
            await page.waitForFunction(() => {
              const image = document.querySelector("#main .catalog-area .card .art img");
              return Boolean(image && image.complete && image.naturalWidth > 0);
            }, null, { timeout: 15000 });
            result.storefrontFirstProductImageReadyMs = Math.round(await page.evaluate(() => performance.now()));
            result.storefrontFirstProductImageStages = await page.evaluate(async () => {
              const image = document.querySelector("#main .catalog-area .card .art img");
              if (!image) return null;
              const url = image.currentSrc || image.src;
              let host = "other";
              try {
                const hostname = new URL(url).hostname;
                if (hostname.includes("supabase")) host = "supabase";
                else if (/(?:\.r2\.dev|\.r2\.cloudflarestorage\.com|cloudflarestorage)/i.test(hostname)) host = "r2";
              } catch {}
              const resource = performance.getEntriesByType("resource")
                .filter(entry => entry.name === url)
                .sort((left, right) => right.responseEnd - left.responseEnd)[0];
              const urlAvailableAt = window.__storeNestImageUrlAvailable?.get(image);
              const completeAt = performance.now();
              let decodeCompleteMs = null;
              try {
                await image.decode();
                decodeCompleteMs = Math.round(performance.now());
              } catch {}
              await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
              const rect = image.getBoundingClientRect();
              const style = getComputedStyle(image);
              const renderOpportunityMs = image.isConnected && rect.width > 0 && rect.height > 0
                && style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0
                ? Math.round(performance.now()) : null;
              return {
                sourceHost: host,
                urlAvailableMs: Number.isFinite(urlAvailableAt) ? Math.round(urlAvailableAt) : null,
                completeMs: Math.round(completeAt),
                requestStartMs: resource ? Math.round(resource.startTime) : null,
                responseStartMs: resource && resource.responseStart > 0 ? Math.round(resource.responseStart) : null,
                responseEndMs: resource && resource.responseEnd > 0 ? Math.round(resource.responseEnd) : null,
                resourceTransferBytes: resource ? Math.round(resource.transferSize || 0) : null,
                decodeCompleteMs,
                renderOpportunityMs
              };
            });
          } catch {}
          result.storefrontNetwork = monitor.snapshot(...storefrontPositions);
          const repeatPositions = monitor.positions();
          result.storefrontRepeat = await measureNavigation(page, cdp, monitor, origin, server, storefrontUrl, "__storefront__");
          result.storefrontRepeatNetwork = monitor.snapshot(...repeatPositions);
        }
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
      await page.goto(home, { waitUntil: "commit", timeout: 15000 });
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
  blocked.allowedPublicReadOnlyRpcRequests = 0;
  await context.addInitScript(() => {
    try { Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true, effectiveType: "4g", rtt: 50, downlink: 5 } }); } catch {}
  });
  await context.route("**/*", async route => {
    const method = route.request().method().toUpperCase();
    if (method === "OPTIONS") return route.continue();
    if (isApprovedPublicReadRpc(route.request())) {
      blocked.allowedPublicReadOnlyRpcRequests++;
      return route.continue();
    }
    if (method !== "GET" && method !== "HEAD") { blocked.count++; return route.abort("blockedbyclient"); }
    return route.continue();
  });
  const page = await context.newPage();
  await page.goto(origin, { waitUntil: "commit", timeout: 15000 }).catch(() => {});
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
  await page.locator("#storenestChatLauncher").focus().catch(() => {});
  await page.waitForTimeout(700);
  const after = await page.evaluate(() => performance.getEntriesByType("resource").filter(entry => {
    try { const url = new URL(entry.name); return url.hostname.includes("supabase") && url.href.includes("performance-probe"); } catch { return false; }
  }).length);
  const chatPreloadSuppressed = await page.evaluate(() => !performance.getEntriesByType("resource").some(entry => {
    try { return new URL(entry.name).pathname === "/messaging-centre.js"; } catch { return false; }
  }));
  let chatIntentLoads = false;
  try {
    await page.locator("#storenestChatLauncher").click({ timeout: 5000 });
    await page.waitForFunction(() => performance.getEntriesByType("resource").some(entry => {
      try { return new URL(entry.name).pathname === "/messaging-centre.js"; } catch { return false; }
    }), null, { timeout: 10000 });
    chatIntentLoads = true;
  } catch {}
  await context.close();
  await server.close();
  return {
    saveDataEnabled: probeSetup.saveData,
    probeInserted: probeSetup.inserted,
    existingProbeRequests: before,
    prefetchProbeRequests: after,
    prefetchSuppressed: probeSetup.saveData && probeSetup.inserted && after === 0,
    chatPreloadSuppressed: probeSetup.saveData && chatPreloadSuppressed,
    chatIntentLoads,
    blockedNonReadRequests: blocked.count
  };
}

async function runPublicMediaCacheCheck(browser, root) {
  const server = await createStaticServer(root);
  const origin = server.baseUrl;
  const blocked = { count: 0 };
  const profile = PROFILES.find(item => item.name === "mobile-4g");
  const { context, page, cdp, monitor } = await makePage(browser, profile, origin, blocked, {
    preserveHttpCache: true,
    blockServiceWorker: true
  });
  const imageRecords = [];
  const recordsByRequestId = new Map();
  const cacheServedRequestIds = new Set();
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: false });
  cdp.on("Network.responseReceived", event => {
    if (event.type !== "Image") return;
    const info = classify(event.response.url, origin);
    const headers = event.response.headers || {};
    const record = {
      host: info.host,
      status: event.response.status,
      cacheControl: headers["cache-control"] || headers["Cache-Control"] || null,
      fromDiskCache: Boolean(event.response.fromDiskCache),
      fromServiceWorker: Boolean(event.response.fromServiceWorker),
      servedFromCache: cacheServedRequestIds.has(event.requestId),
      encodedBytes: null
    };
    recordsByRequestId.set(event.requestId, record);
    imageRecords.push(record);
  });
  cdp.on("Network.requestServedFromCache", event => {
    cacheServedRequestIds.add(event.requestId);
    const record = recordsByRequestId.get(event.requestId);
    if (record) record.servedFromCache = true;
  });
  cdp.on("Network.loadingFinished", event => {
    const record = recordsByRequestId.get(event.requestId);
    if (record) record.encodedBytes = Math.round(event.encodedDataLength || 0);
  });

  const result = { networkProfile: profile.name, browserHttpCacheEnabled: true };
  const summarizeVisit = records => ({
    imageRequests: records.length,
    successfulImageRequests: records.filter(item => item.status >= 200 && item.status < 400).length,
    imageHosts: [...new Set(records.map(item => item.host))],
    responseCacheControl: [...new Set(records.map(item => item.cacheControl).filter(Boolean))],
    browserCacheHits: records.filter(item => item.fromDiskCache || item.servedFromCache).length,
    serviceWorkerImageResponses: records.filter(item => item.fromServiceWorker).length,
    encodedImageBytes: records.reduce((sum, item) => sum + (item.encodedBytes || 0), 0)
  });
  try {
    await page.goto(origin, { waitUntil: "commit", timeout: 15000 });
    await waitForHomeReady(page);
    await page.locator("#marketplaceCategoryGrid [data-market-category]").first().click({ timeout: 10000 });
    const businessLink = page.locator('#searchResults a[data-business-slug]').first();
    await businessLink.waitFor({ state: "visible", timeout: 15000 });
    const href = await businessLink.getAttribute("href");
    if (!href) throw new Error("Public business link had no storefront URL");
    result.publicStorefrontAvailable = true;
    const storefrontUrl = new URL(href, origin).href;

    let imageStart = imageRecords.length;
    await page.goto(storefrontUrl, { waitUntil: "commit", timeout: 15000 });
    await waitForDocumentReady(page, "__storefront__");
    await page.waitForFunction(() => {
      const image = document.querySelector("#main .catalog-area .card .art img");
      return Boolean(image && image.complete && image.naturalWidth > 0);
    }, null, { timeout: 20000 });
    await Promise.race([page.waitForLoadState("load").catch(() => {}), page.waitForTimeout(500)]);
    result.firstVisit = summarizeVisit(imageRecords.slice(imageStart));

    imageStart = imageRecords.length;
    await page.goto(storefrontUrl, { waitUntil: "commit", timeout: 15000 });
    await waitForDocumentReady(page, "__storefront__");
    await page.waitForFunction(() => {
      const image = document.querySelector("#main .catalog-area .card .art img");
      return Boolean(image && image.complete && image.naturalWidth > 0);
    }, null, { timeout: 20000 });
    await Promise.race([page.waitForLoadState("load").catch(() => {}), page.waitForTimeout(500)]);
    result.repeatVisit = summarizeVisit(imageRecords.slice(imageStart));
    result.cacheHitRate = result.repeatVisit.imageRequests
      ? result.repeatVisit.browserCacheHits / result.repeatVisit.imageRequests
      : null;
    result.r2ImagesObserved = imageRecords.some(item => item.host === "r2");
    result.blockedNonReadRequests = blocked.count;
    result.allowedPublicReadOnlyRpcRequests = blocked.allowedPublicReadOnlyRpcRequests || 0;
  } catch (error) {
    result.error = String(error.message || error).slice(0, 300);
    result.partialImageObservations = summarizeVisit(imageRecords);
    result.blockedNonReadRequests = blocked.count;
    result.allowedPublicReadOnlyRpcRequests = blocked.allowedPublicReadOnlyRpcRequests || 0;
  } finally {
    await context.close();
    await server.close();
  }
  return result;
}

function workerCacheName(root) {
  const source = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  return source.match(/const\s+CACHE_NAME\s*=\s*["']([^"']+)["']/)?.[1] || null;
}

async function verifyServiceWorkerUpdate(browser, initialRoot, updatedRoot) {
  const initialCacheName = workerCacheName(initialRoot);
  const targetCacheName = workerCacheName(updatedRoot);
  const server = await createStaticServer(initialRoot);
  const origin = server.baseUrl;
  const blocked = { count: 0 };
  const profile = PROFILES.find(item => item.name === "desktop-broadband");
  const context = await browser.newContext(makeContextOptions(profile));
  await context.route("**/*", async route => {
    const method = route.request().method().toUpperCase();
    if (method === "OPTIONS") return route.continue();
    if (method !== "GET" && method !== "HEAD") { blocked.count++; return route.abort("blockedbyclient"); }
    return route.continue();
  });
  let page = await context.newPage();
  const secondTab = await context.newPage();
  const result = { initialCacheName, targetCacheName, started: true };
  try {
    await page.goto(origin, { waitUntil: "commit", timeout: 15000 });
    await waitForHomeReady(page);
    await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: 20000 });
    await page.waitForFunction(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return Boolean(registration && !registration.installing && !registration.waiting);
    }, null, { timeout: 15000 });
    await secondTab.goto(origin, { waitUntil: "commit", timeout: 15000 });
    await secondTab.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: 15000 });
    result.initialMultipleTabsControlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller)) &&
      await secondTab.evaluate(() => Boolean(navigator.serviceWorker.controller));
    result.initialCachePresent = initialCacheName && await page.evaluate(async name => (await caches.keys()).includes(name), initialCacheName);
    await page.evaluate(() => caches.open("perf-test-preserve-cache"));
    server.setRoot(updatedRoot);

    server.setResponseOverride("/chat-launcher.js", { body: "window.__swInstallFixture = true;", cacheControl: "private" });
    result.failedInstall = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) return { observed: false, updateCompleted: false };
      const failedWorker = new Promise(resolve => {
        const timer = setTimeout(() => resolve(false), 12000);
        registration.addEventListener("updatefound", () => {
          const worker = registration.installing;
          if (!worker) return;
          worker.addEventListener("statechange", () => {
            if (worker.state === "redundant") { clearTimeout(timer); resolve(true); }
          });
        }, { once: true });
      });
      const update = registration.update().then(() => true, () => false);
      const [observed, updateCompleted] = await Promise.all([failedWorker, update]);
      return { observed, updateCompleted };
    });
    result.failedInstallPreservedOldCache = await page.evaluate(async name => (await caches.keys()).includes(name), initialCacheName);
    result.failedInstallRemovedPartialCache = !(await page.evaluate(async name => (await caches.keys()).includes(name), targetCacheName));
    result.failedInstallKeptOldController = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return Boolean(registration?.active && navigator.serviceWorker.controller === registration.active);
    });
    result.failedInstallHomeStillUsable = await page.locator("#storeSearchInput").isVisible({ timeout: 5000 }).catch(() => false);
    await context.setOffline(true);
    try {
      await page.goto(origin, { waitUntil: "commit", timeout: 10000 });
      result.failedInstallOldShellOfflineAvailable = await page.locator("#storeSearchInput").isVisible({ timeout: 5000 });
    } catch { result.failedInstallOldShellOfflineAvailable = false; }
    await context.setOffline(false);

    server.clearResponseOverride("/chat-launcher.js");
    const watchControllerChanges = () => {
      window.__storeNestControllerChangeCount = 0;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        window.__storeNestControllerChangeCount++;
      });
    };
    await page.evaluate(watchControllerChanges);
    await secondTab.evaluate(watchControllerChanges);
    result.registrationUpdateCompleted = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) return false;
      return Promise.race([
        registration.update().then(() => true, () => false),
        new Promise(resolve => setTimeout(() => resolve(false), 12000))
      ]);
    });
    result.updatedWorkerWaitedForActiveClients = await page.waitForFunction(async target => {
      const registration = await navigator.serviceWorker.getRegistration();
      return Boolean(registration?.waiting && registration.waiting.state === "installed" &&
        registration.active && registration.active.state === "activated" &&
        (await caches.keys()).includes(target));
    }, targetCacheName, { timeout: 25000 }).then(() => true, () => false);
    result.oldShellRetainedWhileActiveTabsOpen = await page.evaluate(async name => (await caches.keys()).includes(name), initialCacheName);
    result.newCachePresentWhileWaiting = await page.evaluate(async name => (await caches.keys()).includes(name), targetCacheName);
    result.bothOldTabsStayedControlled = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return Boolean(registration?.active && navigator.serviceWorker.controller === registration.active);
    }) && await secondTab.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return Boolean(registration?.active && navigator.serviceWorker.controller === registration.active);
    });
    result.noControllerChangeWhileActiveClientsOpen = await page.evaluate(() => window.__storeNestControllerChangeCount === 0) &&
      await secondTab.evaluate(() => window.__storeNestControllerChangeCount === 0);
    result.workerStateWhileOldClientsOpen = await page.evaluate(async ({ oldCacheName, updatedCacheName }) => {
      const registration = await navigator.serviceWorker.getRegistration();
      const cacheNames = await caches.keys();
      return {
        activeState: registration?.active?.state || null,
        waitingState: registration?.waiting?.state || null,
        controllerMatchesActive: Boolean(registration?.active && navigator.serviceWorker.controller === registration.active),
        oldCachePresent: cacheNames.includes(oldCacheName),
        updatedCachePresent: cacheNames.includes(updatedCacheName)
      };
    }, { oldCacheName: initialCacheName, updatedCacheName: targetCacheName });
    result.waitingWorkerDidNotReplaceActiveWorker = result.noControllerChangeWhileActiveClientsOpen &&
      result.bothOldTabsStayedControlled && result.oldShellRetainedWhileActiveTabsOpen &&
      result.newCachePresentWhileWaiting;

    // The update is deliberately allowed to wait until old tabs close. This
    // avoids forcing a controller change or reload during an active session.
    await page.close();
    await secondTab.close();
    page = await context.newPage();
    await page.goto(origin, { waitUntil: "commit", timeout: 15000 });
    result.oldClientsClosedForActivation = true;
    await page.waitForFunction(async target => {
      const registration = await navigator.serviceWorker.getRegistration();
      const keys = await caches.keys();
      return Boolean(registration?.active && registration.active.state === "activated" &&
        navigator.serviceWorker.controller === registration.active && keys.includes(target));
    }, targetCacheName, { timeout: 25000 });
    result.updatedWorkerActivatedAfterOldClientsClosed = true;
    result.cacheKeysAfterUpdate = await page.evaluate(async () => caches.keys());
    result.newCachePresent = result.cacheKeysAfterUpdate.includes(targetCacheName);
    result.oldShellRemovedAfterClientsClosed = !result.cacheKeysAfterUpdate.includes(initialCacheName);
    result.unrelatedCachePreserved = result.cacheKeysAfterUpdate.includes("perf-test-preserve-cache");

    result.publicCacheProbe = await page.evaluate(async target => {
      const url = new URL("/public-cache-probe.js", location.origin).href;
      const requestCompleted = await fetch(url, { cache: "reload" }).then(() => true, () => false);
      const cache = await caches.open(target);
      return { requestCompleted, cachedByNewWorker: Boolean(await cache.match(url)) };
    }, targetCacheName);
    result.newWorkerHandlesPublicCacheProbe = result.publicCacheProbe.cachedByNewWorker;

    const probeCountsBefore = Object.fromEntries(["api", "private", "noStore", "authorized"].map(key => [key, server.probes[key]]));
    result.cacheSafetyResponses = await page.evaluate(async target => {
      const urls = ["/api/perf-probe.js", "/private-probe.js", "/no-store-probe.js"];
      for (const url of urls) {
        await (await fetch(url, { cache: "reload" })).text();
        await (await fetch(url, { cache: "reload" })).text();
      }
      for (let i = 0; i < 2; i++) await (await fetch("/authorized-probe.js", { cache: "reload", headers: { Authorization: "Bearer perf-test-only" } })).text();
      const cache = await caches.open(target);
      const paths = ["/api/perf-probe.js", "/private-probe.js", "/no-store-probe.js", "/authorized-probe.js", "/public-cache-probe.js"];
      const cached = {};
      for (const item of paths) cached[item] = Boolean(await cache.match(new URL(item, location.origin).href));
      return cached;
    }, targetCacheName);
    result.probeRequests = Object.fromEntries(Object.keys(probeCountsBefore).map(key => [key, server.probes[key] - probeCountsBefore[key]]));
    result.cacheSafetyPassed = Object.values(result.probeRequests).every(count => count === 2) &&
      ["/api/perf-probe.js", "/private-probe.js", "/no-store-probe.js", "/authorized-probe.js"].every(path => !result.cacheSafetyResponses[path]) &&
      result.cacheSafetyResponses["/public-cache-probe.js"] === true;

    await context.setOffline(true);
    await page.goto(origin, { waitUntil: "commit", timeout: 10000 });
    result.offlineHomeAvailable = await page.locator("#storeSearchInput").isVisible({ timeout: 5000 });
    await context.setOffline(false);
    await page.goto(origin, { waitUntil: "commit", timeout: 10000 });
    result.reconnectionAvailable = await page.locator("#storeSearchInput").isVisible({ timeout: 10000 });
    result.blockedNonReadRequests = blocked.count;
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

function formatSummary(value) {
  if (!value || value.median == null) return "n/a";
  return `${value.median} (${value.p25}–${value.p75}; n=${value.n})`;
}

function percentChange(before, after) {
  if (!Number.isFinite(before) || before === 0 || !Number.isFinite(after)) return "n/a";
  const value = (1 - after / before) * 100;
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
}

function markdownReport(data) {
  const lines = [
    "# StoreNest performance comparison",
    "",
    `- Status: **${data.status}**. ${data.completedSamples}/${data.metadata.plannedSamples} startup samples completed.`,
    ...data.metadata.versions.map(version => `- ${version.name}: \`${version.commit}\`.`),
    `- Samples: up to ${data.metadata.runsPerProfile} per version and network condition; clean anonymous browser contexts.`,
    `- Lab: ${data.metadata.runner || "Local Chromium runner"}; source trees use equivalent Brotli-capable static servers. Writes and unapproved non-read requests are blocked; only the three reviewed public read-only catalogue RPCs may use POST. These results are not Vercel edge or South African handset measurements.`,
    "- Ready time is captured as soon as the essential controls become visible and enabled; the full page `load` event is not a readiness gate. Reported ranges are p25–p75 and include successful-run counts. Chat Centre acknowledgement captures the visible loading state or open panel, while usable time waits for the message list; scripted timings are not INP.",
    "- Resource bytes combine visible response `Content-Length` values and same-origin Resource Timing where available. Cross-origin timing restrictions can hide byte counts.",
    "",
    "## Cold and returning startup",
    "",
    "| Condition | Version | Cold ready ms | Cold LCP ms | Cold CLS | Cold TBT ms | Cold requests | Cold bytes | Returning ready ms | Returning LCP ms | Returning requests | Returning bytes |",
    "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|"
  ];
  for (const profile of PROFILES) {
    for (const version of VERSIONS) {
      const variant = version.name;
      const group = data.summary[profile.name]?.[variant];
      if (!group) continue;
      lines.push(`| ${profile.name} | ${variant} | ${formatSummary(group.cold.readyMs)} | ${formatSummary(group.cold.lcpMs)} | ${formatSummary(group.cold.cls)} | ${formatSummary(group.cold.tbtMs)} | ${formatSummary(group.cold.requests)} | ${formatSummary(group.cold.contentLengthBytes)} | ${formatSummary(group.returning.readyMs)} | ${formatSummary(group.returning.lcpMs)} | ${formatSummary(group.returning.requests)} | ${formatSummary(group.returning.contentLengthBytes)} |`);
    }
  }
  lines.push("", "## Chat Centre first and repeat opening", "", "The first and second opening are measured for every startup sample. UI acknowledgement is separate from the message list leaving its loading state.", "", "| Condition | Version | First UI ack ms | First usable list ms | Second UI ack ms | Second usable list ms | First-open requests | First-open bytes |", "|---|---|---:|---:|---:|---:|---:|---:|");
  for (const profile of PROFILES) {
    for (const version of VERSIONS) {
      const group = data.summary[profile.name]?.[version.name];
      if (!group) continue;
      lines.push(`| ${profile.name} | ${version.name} | ${formatSummary(group.chatFirstOpenUiAckMs)} | ${formatSummary(group.chatFirstOpenUsableMs)} | ${formatSummary(group.chatSecondOpenUiAckMs)} | ${formatSummary(group.chatSecondOpenUsableMs)} | ${formatSummary(group.chatFirstOpenRequests)} | ${formatSummary(group.chatFirstOpenTransferredBytes)} |`);
    }
  }
  lines.push("", "## Startup deltas", "", "Positive percentages indicate less time/transfer than the compared version; negative values indicate an increase.", "", "| Condition | Compared versions | Cold readiness | Returning readiness | Cold bytes |", "|---|---|---:|---:|---:|");
  for (const profile of PROFILES) {
    const base = data.summary[profile.name]?.baseline;
    if (!base) continue;
    for (const version of VERSIONS.filter(item => item.name !== "baseline")) {
      const next = data.summary[profile.name]?.[version.name];
      if (!next) continue;
      lines.push(`| ${profile.name} | baseline → ${version.name} | ${percentChange(base.cold.readyMs.median, next.cold.readyMs.median)} | ${percentChange(base.returning.readyMs.median, next.returning.readyMs.median)} | ${percentChange(base.cold.contentLengthBytes.median, next.cold.contentLengthBytes.median)} |`);
    }
  }
  lines.push("", "## Network and CPU profiles", "", "| Condition | Viewport | Latency | Down / up | CPU throttle |", "|---|---:|---:|---:|---:|");
  for (const profile of data.metadata.conditions) lines.push(`| ${profile.name} | ${profile.viewport.width}×${profile.viewport.height} | ${profile.latencyMs} ms | ${Math.round(profile.downloadBps / 1000)} / ${Math.round(profile.uploadBps / 1000)} kbit/s | ${profile.cpuRate}× |`);
  lines.push("", "## Public marketplace journeys", "", "Search uses a real business surfaced by the category browse, searches by its displayed name, and checks that the same business slug appears in the search results. The name and slug are used in memory only; they are not written to the report. Phase 2 and Phase 3 each run these journeys in all five samples per profile. Baseline and previous versions run them in the first sample only.", "", "| Condition | Version | Search response ms | Matching search samples | Category data ready ms | Storefront data ready ms | First listing ms | First image ready ms |", "|---|---|---:|---:|---:|---:|---:|---:|");
  for (const profile of PROFILES) {
    for (const version of VERSIONS) {
      const group = data.summary[profile.name]?.[version.name];
      if (!group) continue;
      lines.push(`| ${profile.name} | ${version.name} | ${formatSummary(group.searchResponseMs)} | ${group.searchMatchedRuns}/${group.searchMeasuredRuns} | ${formatSummary(group.categoryDataReadyMs)} | ${formatSummary(group.storefront.readyMs)} | ${formatSummary(group.storefrontFirstListingReadyMs)} | ${formatSummary(group.storefrontFirstProductImageReadyMs)} |`);
    }
  }
  lines.push("", "## First storefront image stages", "", "Times are relative to storefront navigation. Resource Timing fields may be unavailable for cross-origin images. Render opportunity means the decoded image remained visible with nonzero geometry across two animation frames; it is not a direct measurement of display hardware presentation.", "", "| Condition | Version | URL assigned ms | Request start ms | Response start ms | Response end ms | Decode complete ms | Render opportunity ms | Image source |", "|---|---|---:|---:|---:|---:|---:|---:|---|");
  for (const profile of PROFILES) {
    for (const version of VERSIONS) {
      const group = data.summary[profile.name]?.[version.name];
      if (!group) continue;
      lines.push(`| ${profile.name} | ${version.name} | ${formatSummary(group.storefrontFirstImageUrlAvailableMs)} | ${formatSummary(group.storefrontFirstImageRequestStartMs)} | ${formatSummary(group.storefrontFirstImageResponseStartMs)} | ${formatSummary(group.storefrontFirstImageResponseEndMs)} | ${formatSummary(group.storefrontFirstImageDecodeCompleteMs)} | ${formatSummary(group.storefrontFirstImageRenderOpportunityMs)} | Supabase ${group.storefrontFirstImageSupabaseRuns}; R2 ${group.storefrontFirstImageR2Runs}; other ${group.storefrontFirstImageOtherRuns} |`);
    }
  }
  lines.push("", "These browser runs are anonymous. No authorized customer or business account was available for an end-to-end session test; no order, booking, payment or other write request is performed.", "", "## Service worker verification", "");
  for (const [name, result] of Object.entries(data.serviceWorkerUpdates || {})) lines.push(`### ${name}`, "", `\`${JSON.stringify(result)}\``, "");
  lines.push("## Public image browser-cache check", "", `\`${JSON.stringify(data.publicMediaCacheCheck)}\``, "", "This separate mobile 4G check enables the browser HTTP cache and compares two visits to an available public storefront. Image origins are reported by category only; no image URLs or listing data are stored.", "");
  lines.push("## Save Data check", "", `\`${JSON.stringify(data.saveDataCheck)}\``, "", "## Limits", "", "These are controlled browser laboratory measurements. The workflow does not test real login/logout or account switching, and does not claim field LCP/INP or deployed South African network performance. Public storefront and R2 checks depend on an available public listing in the live catalogue; local anonymous routes may have no listing data.", "");
  return lines.join("\n");
}

function writeProgress(data, final = false) {
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.mkdirSync(path.dirname(REPORT), { recursive: true });
  fs.writeFileSync(OUTPUT, JSON.stringify(data, null, 2));
  if (final) fs.writeFileSync(REPORT, markdownReport(data));
  else fs.writeFileSync(REPORT, `# StoreNest performance comparison\n\n- Status: running\n- Completed startup samples: ${data.completedSamples}/${data.metadata.plannedSamples}\n- Most recent check: ${data.lastProgress || "initializing"}\n- Partial observations are preserved in the JSON file.\n`);
  if (final && process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdownReport(data) + "\n");
}

async function main() {
  const versions = VERSIONS.map(version => ({
    name: version.name,
    commit: version.name === "baseline" ? (process.env.STORENEST_BASELINE_SHA || "a869ba25e5e61d8b325894f8f1977b0d567cd59c")
      : version.name === "previous" ? (process.env.STORENEST_PREVIOUS_SHA || "60e8c842747864991f6666961db28f7c66ecfd92")
        : version.name === "phase2" ? (process.env.STORENEST_PHASE2_SHA || "75170ae1f07d994267a91f8f338d83e3e88d10aa")
          : (process.env.GITHUB_SHA || "local-phase3-source")
  }));
  const metadata = {
    generatedAt: new Date().toISOString(),
    runsPerProfile: RUNS,
    plannedSamples: VERSIONS.length * PROFILES.length * RUNS,
    versions,
    runner: process.env.GITHUB_ACTIONS ? "GitHub-hosted Linux runner" : `Local Chromium ${process.version}`,
    conditions: PROFILES.map(({ name, latencyMs, downloadBps, uploadBps, cpuRate, viewport }) => ({ name, latencyMs, downloadBps, uploadBps, cpuRate, viewport }))
  };
  const samples = [];
  const data = { metadata, status: "running", completedSamples: 0, lastProgress: "initializing", samples, summary: {}, serviceWorkerUpdates: {}, saveDataCheck: null, publicMediaCacheCheck: null };
  writeProgress(data);
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  try {
    for (const profile of PROFILES) {
      for (const version of VERSIONS) {
        for (let run = 1; run <= RUNS; run++) {
          let sample;
          try { sample = await measureSample(browser, version.name, version.root, profile, run); }
          catch (error) { sample = { variant: version.name, profile: profile.name, run, error: String(error.stack || error).slice(0, 1200) }; }
          samples.push(sample);
          data.completedSamples = samples.length;
          data.lastProgress = `${version.name} / ${profile.name} / run ${run}: ${sample.cold?.readyMs == null ? "readiness incomplete" : `${sample.cold.readyMs} ms ready`}`;
          writeProgress(data);
          console.log(data.lastProgress);
        }
      }
    }
    try { data.saveDataCheck = await runSaveDataCheck(browser, OPTIMIZED_DIR); }
    catch (error) { data.saveDataCheck = { error: String(error.message || error).slice(0, 300) }; }
    writeProgress(data);
    try { data.publicMediaCacheCheck = await runPublicMediaCacheCheck(browser, OPTIMIZED_DIR); }
    catch (error) { data.publicMediaCacheCheck = { error: String(error.message || error).slice(0, 300) }; }
    data.lastProgress = "public image browser-cache check recorded";
    writeProgress(data);
    const updatePairs = [
      ["baselineToPhase3", BASELINE_DIR],
      ...(PREVIOUS_DIR ? [["previousToPhase3", PREVIOUS_DIR]] : [])
    ];
    for (const [name, initialRoot] of updatePairs) {
      try { data.serviceWorkerUpdates[name] = await verifyServiceWorkerUpdate(browser, initialRoot, OPTIMIZED_DIR); }
      catch (error) { data.serviceWorkerUpdates[name] = { error: String(error.message || error).slice(0, 300) }; }
      data.lastProgress = `service worker ${name} check recorded`;
      writeProgress(data);
    }
    const summary = {};
    for (const profile of PROFILES) {
      summary[profile.name] = {};
      for (const version of VERSIONS) {
        const group = samples.filter(sample => sample.profile === profile.name && sample.variant === version.name);
        const coldSuccesses = group.filter(sample => Number.isFinite(sample.cold?.readyMs)).length;
        summary[profile.name][version.name] = {
          samplesPlanned: RUNS,
          samplesCompleted: group.length,
          coldReadinessSuccesses: coldSuccesses,
          coldReadinessIncomplete: Math.max(0, RUNS - coldSuccesses),
          cold: summarizeRuns(group, "cold"),
          returning: summarizeRuns(group, "returning"),
          menuOpenMs: summarize(group, sample => sample.menuOpenMs),
          chatOpenMs: summarize(group, sample => sample.chatOpenMs),
          chatFirstOpenUiAckMs: summarize(group, sample => sample.chatFirstOpenUiAckMs),
          chatFirstOpenUsableMs: summarize(group, sample => sample.chatFirstOpenUsableMs),
          chatSecondOpenUiAckMs: summarize(group, sample => sample.chatSecondOpenUiAckMs),
          chatSecondOpenUsableMs: summarize(group, sample => sample.chatSecondOpenUsableMs),
          chatFirstOpenRequests: summarize(group, sample => sample.chatFirstOpenRequests),
          chatFirstOpenTransferredBytes: summarize(group, sample => sample.chatFirstOpenTransferredBytes),
          chatLoadedBeforeIntentRuns: group.filter(sample => sample.chatLoadedBeforeIntent).length,
          serviceWorkerInstallMs: summarize(group, sample => sample.serviceWorkerInstallMs),
          basket: summarize(group, sample => sample.routes?.basket?.readyMs),
          customerAccount: summarize(group, sample => sample.routes?.customerAccount?.readyMs),
          ownerAccountStart: summarize(group, sample => sample.routes?.ownerAccountStart?.readyMs),
          storefront: summarize(group, sample => sample.storefront?.readyMs),
          storefrontRepeat: summarize(group, sample => sample.storefrontRepeat?.readyMs),
          searchResponseMs: summarize(group, sample => sample.searchResponseMs),
          searchRequests: summarize(group, sample => sample.searchRequests?.allowedPublicReadOnlyRpcRequests),
          searchMatchedRuns: group.filter(sample => sample.searchMatchesSeed === true).length,
          searchMeasuredRuns: group.filter(sample => typeof sample.searchMatchesSeed === "boolean").length,
          categoryFirstProductImageReadyMs: summarize(group, sample => sample.categoryFirstProductImageReadyMs),
          storefrontFirstListingReadyMs: summarize(group, sample => sample.storefrontFirstListingReadyMs),
          storefrontFirstProductImageReadyMs: summarize(group, sample => sample.storefrontFirstProductImageReadyMs),
          storefrontFirstImageUrlAvailableMs: summarize(group, sample => sample.storefrontFirstProductImageStages?.urlAvailableMs),
          storefrontFirstImageRequestStartMs: summarize(group, sample => sample.storefrontFirstProductImageStages?.requestStartMs),
          storefrontFirstImageResponseStartMs: summarize(group, sample => sample.storefrontFirstProductImageStages?.responseStartMs),
          storefrontFirstImageResponseEndMs: summarize(group, sample => sample.storefrontFirstProductImageStages?.responseEndMs),
          storefrontFirstImageDecodeCompleteMs: summarize(group, sample => sample.storefrontFirstProductImageStages?.decodeCompleteMs),
          storefrontFirstImageRenderOpportunityMs: summarize(group, sample => sample.storefrontFirstProductImageStages?.renderOpportunityMs),
          storefrontFirstImageSupabaseRuns: group.filter(sample => sample.storefrontFirstProductImageStages?.sourceHost === "supabase").length,
          storefrontFirstImageR2Runs: group.filter(sample => sample.storefrontFirstProductImageStages?.sourceHost === "r2").length,
          storefrontFirstImageOtherRuns: group.filter(sample => sample.storefrontFirstProductImageStages?.sourceHost === "other").length,
          storefrontImageRequests: summarize(group, sample => sample.storefrontNetwork?.imageRequests),
          storefrontR2ImageRequests: summarize(group, sample => sample.storefrontNetwork?.r2ImageRequests),
          storefrontImageBytes: summarize(group, sample => sample.storefrontNetwork?.imageContentLengthBytes),
          categoryPanelOpenMs: summarize(group, sample => sample.categoryPanelOpenMs),
          categoryDataReadyMs: summarize(group, sample => sample.categoryDataReadyMs),
          categorySupabaseRequests: summarize(group, sample => sample.categoryBrowse?.supabaseRestRequests),
          categoryR2Images: summarize(group, sample => sample.categoryBrowse?.r2ImageRequests),
          offlineShellSuccesses: group.filter(sample => sample.offlineShellAvailable).length,
          storefrontRunsAvailable: group.filter(sample => sample.publicStorefrontAvailable).length
        };
      }
    }
    data.summary = summary;
    data.status = "complete";
    data.lastProgress = "all requested comparisons and checks recorded";
    writeProgress(data, true);
    console.log(JSON.stringify({ output: OUTPUT, report: REPORT, completedSamples: samples.length, serviceWorkerUpdates: data.serviceWorkerUpdates, saveDataCheck: data.saveDataCheck }, null, 2));
    const requiredSwChecks = ["initialMultipleTabsControlled", "failedInstallPreservedOldCache", "failedInstallRemovedPartialCache", "failedInstallKeptOldController", "failedInstallHomeStillUsable", "failedInstallOldShellOfflineAvailable", "registrationUpdateCompleted", "updatedWorkerWaitedForActiveClients", "oldShellRetainedWhileActiveTabsOpen", "newCachePresentWhileWaiting", "bothOldTabsStayedControlled", "noControllerChangeWhileActiveClientsOpen", "waitingWorkerDidNotReplaceActiveWorker", "oldClientsClosedForActivation", "updatedWorkerActivatedAfterOldClientsClosed", "newCachePresent", "oldShellRemovedAfterClientsClosed", "unrelatedCachePreserved", "newWorkerHandlesPublicCacheProbe", "cacheSafetyPassed", "offlineHomeAvailable", "reconnectionAvailable"];
    const swFailures = Object.entries(data.serviceWorkerUpdates).flatMap(([name, result]) => requiredSwChecks.filter(key => result[key] !== true).map(key => `${name}.${key}`));
    const saveDataPassed = data.saveDataCheck?.prefetchSuppressed === true && data.saveDataCheck?.chatPreloadSuppressed === true && data.saveDataCheck?.chatIntentLoads === true;
    if (swFailures.length || !saveDataPassed || samples.length !== metadata.plannedSamples) {
      process.exitCode = 1;
      console.error(JSON.stringify({ swFailures, saveDataPassed, completed: samples.length, planned: metadata.plannedSamples }));
    }
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
