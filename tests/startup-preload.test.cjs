"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");

const index = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");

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
