"use strict";
const { serverlessHandler } = require("../../server/paystack/runtime.cjs");
module.exports = serverlessHandler("webhook");
module.exports.config = { api: { bodyParser: false } };
