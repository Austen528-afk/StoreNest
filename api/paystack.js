"use strict";

const { createPaystackRouter } = require("../server/paystack/router.cjs");

module.exports = createPaystackRouter();
module.exports.config = { api: { bodyParser: false } };
