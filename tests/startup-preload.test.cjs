"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");

const index = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const chatLauncher = fs.readFileSync(path.join(__dirname, "..", "chat-launcher.js"), "utf8");
const messagingCentre = fs.readFileSync(path.join(__dirname, "..", "messaging-centre.js"), "utf8");
const performanceHarness = fs.readFileSync(path.join(__dirname, "performance", "compare.cjs"), "utf8");
const serviceWorker = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");
const chatPages = ["index.html", "storefront.html", "basket.html", "customer-account.html", "business-owner.html"]
  .map(file => fs.readFileSync(path.join(__dirname, "..", file), "utf8"));

test("restores the customer session without requesting order and booking data at startup", () => {
  assert.match(index, /marketplaceAuthClient\.auth\.getSession\(\)/);
  assert.doesNotMatch(index, /syncOverallOrdersBadge\(\);\s*refreshAllCustomerOrders\(/);
  assert.doesNotMatch(index, /updateBookingsBadge\(\);\s*refreshCustomerBookings\(/);
  assert.match(index, /function openAllCustomerOrders\(\)\{[\s\S]*?refreshAllCustomerOrders\(\)/);
  assert.match(index, /overallBookingsButton\.addEventListener\("click",\(\)=>\{[\s\S]*?refreshCustomerBookings\(true\)/);
});

test("background order and booking refreshes run only while their panels are open", () => {
  assert.match(index, /if\(!overallBookingsOverlay\.hidden\)refreshCustomerBookings\(\)/);
  assert.match(index, /if\(!overallOrdersOverlay\.hidden\)refreshAllCustomerOrders\(\{showBusy:false\}\)/);
});

test("messages load after idle or on intent instead of delaying the main application", () => {
  for (const page of chatPages) {
    assert.doesNotMatch(page, /<script[^>]+src=["']\/messaging-centre\.js/);
    assert.doesNotMatch(page, /href=["']\/messaging-centre\.css/);
  }
  assert.match(chatLauncher, /requestIdleCallback\(loadWhenIdle/);
  assert.match(chatLauncher, /element\.src\s*=\s*["']\/messaging-centre\.js["']/);
  assert.match(chatLauncher, /storenest:message-business/);
  assert.match(chatLauncher, /storenest:owner-messages-open/);
  assert.match(messagingCentre, /isPublisherPage && "requestIdleCallback" in window/);
});

test("chat preload respects Save Data and slow links while opening provides immediate feedback", () => {
  assert.match(chatLauncher, /connection\.saveData/);
  assert.match(chatLauncher, /slow-2g\|2g\|3g/);
  assert.match(chatLauncher, /addEventListener\("pointerenter", loadOnIntent/);
  assert.match(chatLauncher, /data-loading="true"/);
  assert.match(chatLauncher, /Opening messages…/);
});

test("customer inbox content is fetched on open and account changes clear prior inbox state", () => {
  const startWatch = messagingCentre.match(/async function startCustomerWatch\(\) \{[\s\S]*?\n  \}/)?.[0] || "";
  const applySession = messagingCentre.match(/function applyCustomerSession\(user\) \{[\s\S]*?\n  \}/)?.[0] || "";
  assert.doesNotMatch(startWatch, /makeCustomerShell\(\)|loadCustomerInbox\(/);
  assert.doesNotMatch(applySession, /loadCustomerInbox\(|getProfile\(/);
  assert.match(applySession, /customer\.rows = \[\]/);
  assert.match(applySession, /refreshCustomerUnreadCount\(\)/);
  assert.match(messagingCentre, /async function openCustomerCentre\(\) \{[\s\S]*?loadCustomerInbox\(\)/);
  assert.match(messagingCentre, /const refresh = chatCentreVisible \? loadCustomerInbox\(\) : refreshCustomerUnreadCount\(\)/);
});

test("service worker waits for existing tabs before activating an updated cache", () => {
  assert.doesNotMatch(serviceWorker, /skipWaiting/);
  assert.match(serviceWorker, /self\.clients\.claim\(\)/);
  assert.match(index, /register\("\/sw\.js",\{updateViaCache:"none"\}\)/);
});

test("performance browser runs allow only the reviewed public read-only RPCs", () => {
  assert.match(performanceHarness, /const PUBLIC_READ_ONLY_RPCS = new Set\(\[[\s\S]*?search_storenest_businesses[\s\S]*?browse_storenest_category[\s\S]*?latest_storenest_category_items/);
  assert.match(performanceHarness, /supabase\\\.\(\?:co\|in\)/);
  assert.match(performanceHarness, /if \(method !== "GET" && method !== "HEAD"\)/);
  assert.doesNotMatch(performanceHarness, /PUBLIC_READ_ONLY_RPCS[^;]*get_my_message_inbox|PUBLIC_READ_ONLY_RPCS[^;]*get_storefront_order_progress/);
});
