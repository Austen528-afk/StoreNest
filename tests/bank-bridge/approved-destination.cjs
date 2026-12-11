"use strict";
const {identity}=require("../../server/bank-bridge/destination.cjs");
const {one}=require("../../server/bank-bridge/storage.cjs");
const fixture={bank_name:"TEST",account_holder:"TEST",account_number:"TEST ONLY",branch_code:"TEST"};
module.exports=admin=>one(admin,"select bridge.approve_verified($1) result",[identity(fixture)]);
