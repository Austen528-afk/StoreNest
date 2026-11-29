"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");

const index = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const storefront = fs.readFileSync(path.join(__dirname, "..", "storefront.html"), "utf8");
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
  assert.doesNotMatch(applySession, /getProfile\(/);
  assert.match(applySession, /if \(identityChanged && customer\.root && !customer\.root\.hidden\) \{[\s\S]*?loadCustomerInbox\(\)/);
  assert.match(applySession, /clearMessageIdentityState\(customer, "customer", customer\.client\)/);
  assert.match(applySession, /customer\.rows = \[\]/);
  assert.match(applySession, /refreshCustomerUnreadCount\(\)/);
  const inboxLoader = messagingCentre.match(/async function loadCustomerInbox\(\) \{[\s\S]*?\n  \}/)?.[0] || "";
  assert.match(inboxLoader, /const userId = customer\.user\.id/);
  assert.match(inboxLoader, /customer\.user\.id !== userId\) return/);
  const threadLoader = messagingCentre.match(/async function loadThreadMessages\(state, mode\) \{[\s\S]*?\n  \}/)?.[0] || "";
  assert.match(threadLoader, /state\.active !== active/);
  assert.match(threadLoader, /\(state\.user && state\.user\.id \|\| null\) !== userId/);
  assert.match(messagingCentre, /async function openCustomerCentre\(\) \{[\s\S]*?loadCustomerInbox\(\)/);
  assert.match(messagingCentre, /const refresh = chatCentreVisible \? loadCustomerInbox\(\) : refreshCustomerUnreadCount\(\)/);
});

test("owner message contacts and business details load only when the Messages view opens", () => {
  const attachOwner = messagingCentre.match(/async function attachOwnerClient\(client, deferInboxLoad\) \{[\s\S]*?\n  \}\n  async function openOwnerInbox/)?.[0] || "";
  const openOwner = messagingCentre.match(/async function openOwnerInbox\(\) \{[\s\S]*?\n  \}\n  async function refreshOwnerInbox/)?.[0] || "";
  const businessReady = messagingCentre.match(/window\.addEventListener\("storenest:owner-business-ready", function \(event\) \{[\s\S]*?\n    \}\);/)?.[0] || "";
  assert.doesNotMatch(attachOwner, /loadBusiness\(|loadMessageContacts\(/);
  assert.match(attachOwner, /refreshOwnerBadge\(\)/);
  assert.doesNotMatch(businessReady, /loadBusiness\(|loadMessageContacts\(/);
  assert.match(businessReady, /openOwnerInbox\(\)/);
  assert.match(openOwner, /loadBusiness\(businessId, client\)/);
  assert.match(openOwner, /owner\.user\.id !== userId \|\| owner\.businessId !== businessId/);
  assert.match(openOwner, /Promise\.all\([\s\S]*?refreshOwnerInbox\(\)[\s\S]*?loadMessageContacts\(owner, "owner", ""\)/);
});

test("owner inbox rows supply the unread badge and each visible refresh uses one inbox request", () => {
  const loadOwnerInbox = messagingCentre.match(/async function loadOwnerConversations\(\) \{[\s\S]*?\n  \}\n  async function refreshOwnerBadge/)?.[0] || "";
  const refreshOwnerInbox = messagingCentre.match(/async function refreshOwnerInbox\(\) \{[\s\S]*?\n  \}\n  function ensureOwnerRealtime/)?.[0] || "";
  const ownerRealtimeRefresh = messagingCentre.match(/function queueOwnerRefresh\(payload\) \{[\s\S]*?\n  \}\n  function makeOwnerShell/)?.[0] || "";
  assert.match(loadOwnerInbox, /rpc\("get_my_message_inbox"\)/);
  assert.match(loadOwnerInbox, /setOwnerBadge\(rows\.reduce/);
  assert.doesNotMatch(refreshOwnerInbox, /refreshOwnerBadge\(|loadBusiness\(/);
  assert.match(refreshOwnerInbox, /loadOwnerConversations\(\)/);
  assert.match(ownerRealtimeRefresh, /if \(messagesSection && !messagesSection\.hidden\) \{[\s\S]*?refreshOwnerInbox\([\s\S]*?\} else refreshOwnerBadge\(\)/);
});

test("private message reads discard results after account changes", () => {
  const ownerInbox = messagingCentre.match(/async function loadOwnerConversations\(\) \{[\s\S]*?\n  \}/)?.[0] || "";
  const ownerBadge = messagingCentre.match(/async function refreshOwnerBadge\(\) \{[\s\S]*?\n  \}/)?.[0] || "";
  const roleInbox = messagingCentre.match(/async function loadRoleInbox\(state, mode\) \{[\s\S]*?\n  \}/)?.[0] || "";
  const contactReads = messagingCentre.match(/async function loadMessageContacts\(state, mode, query\) \{[\s\S]*?\n  \}/)?.[0] || "";
  const threadRead = messagingCentre.match(/async function loadThreadMessages\(state, mode\) \{[\s\S]*?\n  \}/)?.[0] || "";
  const customerSession = messagingCentre.match(/function applyCustomerSession\(user\) \{[\s\S]*?\n  \}/)?.[0] || "";
  assert.match(ownerInbox, /const userId = owner\.user\.id;[\s\S]*?const businessId = owner\.businessId;[\s\S]*?owner\.client !== client \|\| !owner\.user \|\| owner\.user\.id !== userId \|\| owner\.businessId !== businessId/);
  assert.match(ownerBadge, /const userId = owner\.user\.id;[\s\S]*?owner\.client !== client \|\| !owner\.user \|\| owner\.user\.id !== userId \|\| owner\.businessId !== businessId/);
  assert.match(roleInbox, /const userId = state\.user\.id;[\s\S]*?state\.client !== client \|\| !state\.user \|\| state\.user\.id !== userId/);
  assert.match(contactReads, /const userId = state\.user\.id;[\s\S]*?state\.client !== client \|\| !state\.user \|\| state\.user\.id !== userId/);
  assert.match(messagingCentre, /function clearMessageIdentityState\(state, mode, channelClient\)/);
  assert.match(customerSession, /if \(identityChanged\) \{[\s\S]*?clearMessageIdentityState\(customer, "customer", customer\.client\)/);
  assert.match(threadRead, /state\.active !== active \|\| \(state\.user && state\.user\.id \|\| null\) !== userId[\s\S]*?if \(result\.error\)/);
  assert.match(messagingCentre, /else if \(mode === "customer"\) publishCustomerUnreadCount\(0\)/);
  assert.match(messagingCentre, /const identityChanged = !owner\.user \|\| owner\.user\.id !== session\.user\.id;[\s\S]*?if \(identityChanged\) clearMessageIdentityState\(owner, "owner", client\)/);
});

test("saved order and booking tracking remains scoped to the current customer", () => {
  assert.match(index, /function readAllCustomerOrders\(\)\{[\s\S]*?if\(marketplaceCurrentUserId\)return owner===marketplaceCurrentUserId;\s*return owner===null&&order\.sharedTracking===true;/);
  assert.match(index, /function savedBookingsFor\(userId\)\{[\s\S]*?BOOKING_STORAGE_PREFIX\+\(userId\|\|"guest"\)[\s\S]*?\(x\.customerUserId\|\|null\)===\(userId\|\|null\)/);
});

test("public storefront and intent prefetch fetch published business data in one related read", () => {
  const start = storefront.indexOf("async function load(){");
  const end = storefront.indexOf("if(!ownerCataloguePreview)syncCartBadge()", start);
  const publicLoad = start >= 0 && end > start ? storefront.slice(start, end) : "";
  const publicSelect = publicLoad.match(/client\.from\("businesses"\)\.select\("([^\"]+)"\)/)?.[1] || "";
  const prefetch = index.match(/function prefetchStorefrontSnapshot\(slug\)\{[\s\S]*?\n\}/)?.[0] || "";
  const prefetchSelect = prefetch.match(/client\.from\("businesses"\)\s*\.select\("([^\"]+)"\)/)?.[1] || "";
  for (const select of [publicSelect, prefetchSelect]) {
    assert.match(select, /items:business_items\(/);
    assert.match(select, /sections:business_categories\(/);
  }
  assert.doesNotMatch(publicLoad, /client\.from\("business_items"\)|client\.from\("business_categories"\)/);
  assert.match(publicLoad, /\.eq\("is_published",true\)/);
  assert.match(publicLoad, /Number\(a\.display_order\)/);
});

test("chat acknowledgement is measured before the conversation list becomes usable", () => {
  assert.match(performanceHarness, /buttonAcknowledged\s*\|\|\s*centreVisible/);
});

test("public storefront image caching is measured with the browser HTTP cache enabled", () => {
  const check = performanceHarness.match(/async function runPublicMediaCacheCheck\(browser, root\) \{[\s\S]*?\n\}/)?.[0] || "";
  assert.match(check, /Network\.setCacheDisabled", \{ cacheDisabled: false \}/);
  assert.match(check, /Network\.requestServedFromCache/);
  assert.match(check, /fromDiskCache/);
  assert.match(check, /imageHosts/);
  assert.match(performanceHarness, /preserveHttpCache:\s*true/);
  assert.match(performanceHarness, /Fetch\.enable/);
  assert.match(performanceHarness, /Public image browser-cache check/);
});

test("service worker waits for existing tabs before activating an updated cache", () => {
  assert.doesNotMatch(serviceWorker, /skipWaiting/);
  assert.match(serviceWorker, /self\.clients\.claim\(\)/);
  assert.match(index, /register\("\/sw\.js",\{updateViaCache:"none"\}\)/);
  assert.match(performanceHarness, /controllerchange/);
  assert.match(performanceHarness, /noControllerChangeWhileActiveClientsOpen/);
});

test("performance browser runs allow only the reviewed public read-only RPCs", () => {
  assert.match(performanceHarness, /const PUBLIC_READ_ONLY_RPCS = new Set\(\[[\s\S]*?search_storenest_businesses[\s\S]*?browse_storenest_category[\s\S]*?latest_storenest_category_items/);
  assert.match(performanceHarness, /supabase\\\.\(\?:co\|in\)/);
  assert.match(performanceHarness, /if \(method !== "GET" && method !== "HEAD"\)/);
  assert.doesNotMatch(performanceHarness, /PUBLIC_READ_ONLY_RPCS[^;]*get_my_message_inbox|PUBLIC_READ_ONLY_RPCS[^;]*get_storefront_order_progress/);
});

test("marketplace performance checks require a positive search match and record image loading stages", () => {
  assert.match(performanceHarness, /const searchSeed = result\.publicStorefrontAvailable[\s\S]*?businessLink\.locator\("strong"\)\.textContent\(\)/);
  assert.match(performanceHarness, /matchedSlug[\s\S]*?link\.getAttribute\("data-business-slug"\) === expected/);
  assert.match(performanceHarness, /storefrontFirstProductImageStages = await page\.evaluate\(async \(\) => \{/);
  assert.match(performanceHarness, /urlAvailableMs:[\s\S]*?requestStartMs:[\s\S]*?responseStartMs:[\s\S]*?responseEndMs:[\s\S]*?decodeCompleteMs,[\s\S]*?renderOpportunityMs/);
  assert.match(performanceHarness, /const checkMarketplaceJourneys = run === 1 \|\| variant === "phase2" \|\| variant === "phase3"/);
});
