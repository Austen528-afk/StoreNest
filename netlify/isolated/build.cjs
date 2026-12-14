"use strict";
if (process.env.NODE_ENV !== "test" || process.argv[2] !== "--test-output")
  throw Error("Local tests only");
require("../app/build.cjs");
