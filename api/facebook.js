"use strict";
const start = require("../server/facebook/oauth-start.cjs");
const callback = require("../server/facebook/oauth-callback.cjs");
module.exports = function facebook(req,res) {
  const operation=req.query?.operation;
  if(operation==="start") return start(req,res);
  if(operation==="callback") return callback(req,res);
  res.setHeader("Cache-Control","no-store");
  return res.status(404).json({error:"facebook_route_not_found"});
};