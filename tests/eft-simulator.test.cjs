"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {batches,localOnly}=require("../tools/eft/simulator.cjs");
const plan={run:"cd3bef10-74fa-4605-965c-026b8bc2d1db",time:1700000000000,provider:"test",account:"fixture",ref:"SN012",cents:3500};
test("refuses hosted, production and implicit activation",()=>{
  for(const patch of [{NODE_ENV:"production"},{VERCEL:"1"},{VERCEL_ENV:"preview"},{EFT_DEV_SIMULATOR:""}])
    assert.throws(()=>localOnly({NODE_ENV:"development",EFT_DEV_SIMULATOR:"enabled",...patch}));
});
test("retry preserves the payload and lifecycle uses three event IDs for one credit",()=>{
  const p={...plan,scenario:"lifecycle"};
  assert.deepEqual(batches(p),batches(p));
  const rows=batches(p).flat();
  assert.deepEqual(rows.map(e=>e.status),["pending","settled","reversed"]);
  assert.equal(new Set(rows.map(e=>e.event_id)).size,3);
  assert.equal(new Set(rows.map(e=>e.transaction_id)).size,1);
  assert.ok(rows.every(e=>e.metadata.synthetic && e.direction==="credit"));
});
test("rejects invalid amounts and repeated customer references",()=>{
  for(const cents of [0,1.1,-5,Number.MAX_SAFE_INTEGER+1]) assert.throws(()=>batches({...plan,cents,scenario:"correct"}));
  assert.throws(()=>batches({...plan,scenario:"same-amount",secondRef:plan.ref}));
});
