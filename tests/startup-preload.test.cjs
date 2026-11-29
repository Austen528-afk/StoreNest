"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");

const index = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const chatLauncher = fs.readFileSync(path.join(__dirname, "..", "chat-launcher.js"), "utf8");
const messagingCentre = fs.readFileSync(path.join(__dirname, "..", "messaging-centre.js"), "utf8");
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
