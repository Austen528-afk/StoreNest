"use strict";

const { serverlessHandler } = require("../../server/paystack/runtime.cjs");

module.exports = serverlessHandler("reconcile");
