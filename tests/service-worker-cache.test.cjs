const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const WORKER_PATH = path.join(__dirname, "..", "sw.js");
const WORKER_SOURCE = fs.readFileSync(WORKER_PATH, "utf8");
const ORIGIN = "https://store.example";

function cacheKey(request) {
  return new URL(typeof request === "string" ? request : request.url, ORIGIN).href;
}

function createWorker(fetchResponse = () => new Response("network", {
  status: 200,
  headers: { "content-type": "text/plain", "cache-control": "public, max-age=0" }
})) {
  const listeners = new Map();
  const stores = new Map();
  const requests = [];
  const state = { skippedWaiting: false, claimed: false };

  const storage = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const entries = stores.get(name);
      return {
        async addAll(paths) {
          for (const item of paths) {
            const url = new URL(item, ORIGIN).href;
            const response = await fetchImpl(url);
            if (!response.ok) throw new Error("Precache failed: " + url);
            entries.set(url, response.clone());
          }
        },
        async match(request) { return entries.get(cacheKey(request)) || null; },
        async put(request, response) { entries.set(cacheKey(request), response.clone()); }
      };
    },
    async match(request) {
      for (const entries of stores.values()) {
        const response = entries.get(cacheKey(request));
        if (response) return response;
      }
      return null;
    },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); }
  };

  const fetchImpl = async request => {
    const url = typeof request === "string" ? request : request.url;
    requests.push(url);
    return fetchResponse(url, request);
  };
  const self = {
    location: { origin: ORIGIN },
    registration: {},
    clients: { async claim() { state.claimed = true; } },
    addEventListener(type, listener) { listeners.set(type, listener); },
    async skipWaiting() { state.skippedWaiting = true; }
  };
  vm.runInNewContext(WORKER_SOURCE, {
    self,
    caches: storage,
    fetch: fetchImpl,
    URL,
    Response,
    Request,
    Promise,
    Set,
    Map
  }, { filename: WORKER_PATH });

  function dispatch(type, properties = {}) {
    let responsePromise = null;
    const waits = [];
    const event = {
      ...properties,
      respondWith(promise) { responsePromise = Promise.resolve(promise); },
      waitUntil(promise) { waits.push(Promise.resolve(promise)); }
    };
    listeners.get(type)(event);
    return { responsePromise, waits, get responded() { return responsePromise !== null; } };
  }

  return { dispatch, listeners, requests, state, storage, stores };
}

function request(url, { mode = "cors", authorization = false } = {}) {
  const headers = new Headers();
  if (authorization) headers.set("authorization", "Bearer test-token");
  return { method: "GET", url: new URL(url, ORIGIN).href, mode, headers };
}

test("pre-caches only the compact app shell without forcing an active update", async () => {
  const worker = createWorker();
  const install = worker.dispatch("install");
  await Promise.all(install.waits);

  const shell = [...worker.stores.get("storenest-shell-v112").keys()];
  assert.equal(shell.length, 13);
  assert.ok(shell.includes(ORIGIN + "/shop-status.js"));
  assert.ok(shell.includes(ORIGIN + "/"));
  assert.ok(shell.includes(ORIGIN + "/theme.css"));
  assert.ok(!shell.some(url => /(?:business-owner|storefront|analytics-dashboard)\.html?/.test(url)));
  assert.equal(worker.state.skippedWaiting, false);
});

test("failed shell installation removes its partial cache and keeps the old worker active", async () => {
  const worker = createWorker(url => url.endsWith("/theme.css")
    ? new Response("private", { status: 200, headers: { "cache-control": "private" } })
    : new Response("asset", { status: 200, headers: { "cache-control": "public, max-age=0" } }));
  const install = worker.dispatch("install");
  await assert.rejects(Promise.all(install.waits), /Unsafe or unsuccessful app-shell response/);
  assert.equal(worker.stores.has("storenest-shell-v112"), false);
  assert.equal(worker.state.skippedWaiting, false);
});

test("activation removes obsolete StoreNest shells but preserves unrelated caches", async () => {
  const worker = createWorker();
  await worker.storage.open("storenest-shell-v71");
  await worker.storage.open("storenest-shell-v74");
  await worker.storage.open("unrelated-site-cache");
  const activation = worker.dispatch("activate");
  await Promise.all(activation.waits);
  assert.deepEqual((await worker.storage.keys()).sort(), ["unrelated-site-cache"]);
  assert.equal(worker.state.claimed, true);
});

test("serves a cached static asset without a background network request", async () => {
  const worker = createWorker();
  const cache = await worker.storage.open("storenest-shell-v112");
  await cache.put(ORIGIN + "/theme.css", new Response("cached css"));

  const event = worker.dispatch("fetch", { request: request("/theme.css") });
  assert.equal((await event.responsePromise).status, 200);
  assert.equal(await (await event.responsePromise).text(), "cached css");
  assert.deepEqual(worker.requests, []);
});

test("caches a visited public document shell without retaining query values", async () => {
  const worker = createWorker();
  const first = worker.dispatch("fetch", { request: request("/storefront.html?slug=first-store", { mode: "navigate" }) });
  assert.equal(await (await first.responsePromise).text(), "network");
  assert.equal(worker.stores.get("storenest-shell-v112").has(ORIGIN + "/storefront.html"), true);
  assert.equal(worker.stores.get("storenest-shell-v112").has(ORIGIN + "/storefront.html?slug=first-store"), false);

  const second = worker.dispatch("fetch", { request: request("/storefront.html?slug=second-store", { mode: "navigate" }) });
  assert.equal(await (await second.responsePromise).text(), "network");
  assert.equal(worker.requests.length, 2, "Online-first storefront checks the network for each navigation");
});

test("leaves API, authorized, and cross-origin requests outside the cache", async () => {
  const worker = createWorker();
  const api = worker.dispatch("fetch", { request: request("/api/orders?status=ready") });
  const authorizedAsset = worker.dispatch("fetch", { request: request("/theme.css", { authorization: true }) });
  const supabase = worker.dispatch("fetch", { request: request("https://project.supabase.co/rest/v1/storefront_orders") });

  assert.equal(api.responded, false);
  assert.equal(authorizedAsset.responded, false);
  assert.equal(supabase.responded, false);
  assert.deepEqual(worker.requests, []);
  assert.equal(worker.stores.size, 0);
});

test("does not serve the homepage as an offline fallback for an uncached page", async () => {
  const worker = createWorker(() => Promise.reject(new Error("offline")));
  const homeCache = await worker.storage.open("storenest-shell-v112");
  await homeCache.put(ORIGIN + "/", new Response("home shell"));

  const event = worker.dispatch("fetch", { request: request("/publisher.html", { mode: "navigate" }) });
  await assert.rejects(event.responsePromise, /offline/);
});

test("does not cache responses marked private or no-store", async () => {
  const worker = createWorker(() => new Response("private response", {
    status: 200,
    headers: { "cache-control": "private, no-store" }
  }));
  const event = worker.dispatch("fetch", { request: request("/theme.css") });
  await event.responsePromise;
  assert.equal(worker.stores.get("storenest-shell-v112").has(ORIGIN + "/theme.css"), false);
});

test("does not cache responses with authorization or cookie variation, no-cache, or errors", async () => {
  const worker = createWorker(url => {
    if (url.endsWith("/varies-auth.js")) return new Response("auth", { headers: { vary: "authorization" } });
    if (url.endsWith("/varies-cookie.js")) return new Response("cookie", { headers: { vary: "cookie" } });
    if (url.endsWith("/revalidate.js")) return new Response("revalidate", { headers: { "cache-control": "public, no-cache" } });
    if (url.endsWith("/error.js")) return new Response("error", { status: 503 });
    return new Response("ok", { headers: { "cache-control": "public, max-age=0" } });
  });
  const cache = await worker.storage.open("storenest-shell-v112");
  for (const path of ["/varies-auth.js", "/varies-cookie.js", "/revalidate.js", "/error.js"]) {
    const event = worker.dispatch("fetch", { request: request(path) });
    await event.responsePromise;
    assert.equal(await cache.match(new URL(path, ORIGIN).href), null, path + " must not be cached");
  }
});

test("Dashboard and Facebook assets bypass stale installed shell entries while online",async()=>{
  const worker=createWorker();
  const cache=await worker.storage.open("storenest-shell-v112");
  for (const path of ["/business-owner.html","/facebook-products.js","/facebook-products.css","/facebook-oauth.js","/facebook-pages.js","/facebook-api-config.js"]) {
    await cache.put(ORIGIN+path,new Response("stale"));
    const event=worker.dispatch("fetch",{request:request(path,path.endsWith(".html")?{mode:"navigate"}:{})});
    assert.equal(await (await event.responsePromise).text(),"network");
  }
});
