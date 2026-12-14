"use strict";
const fs = require("node:fs");
const assert = require("node:assert/strict");
const source = fs.readFileSync("storefront.html","utf8");
function section(start,end) {
  const first = source.indexOf(start), last = source.indexOf(end,first);
  assert.ok(first >= 0 && last > first);
  return source.slice(first,last);
}
const markup = section('<form id="checkoutForm"','<section id="checkoutSuccessView"');
const handlers = section("function validateCheckoutContact", "function openCart()")
  + section("async function openCheckoutPaymentStep", '$("checkoutForm").addEventListener("submit"');
const selector = fs.readFileSync("payment-selection.js","utf8");
module.exports = {markup, handlers, selector};
