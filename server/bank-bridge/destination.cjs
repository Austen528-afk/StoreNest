"use strict";
const {createHash}=require("node:crypto");
function identity(fields) {
  const keys=["bank_name","account_holder","account_number","branch_code"];
  if (!fields || Object.keys(fields).length!==4) throw Error("Invalid destination identity");
  const hash=createHash("sha256").update("StoreNest/Bridge/destination/v1");
  for (const key of keys) {
    const value=fields[key];
    if (typeof value!=="string" || !value.trim() || value.includes("\0") || Buffer.byteLength(value)>1024)
      throw Error("Invalid destination identity");
    const bytes=Buffer.from(value);
    const length=Buffer.alloc(4);length.writeInt32BE(bytes.length);
    hash.update(length).update(bytes);
  }
  return hash.digest();
}
module.exports={identity};
