"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const vm=require("node:vm");
const page=require("node:fs").readFileSync("business-owner.html","utf8");
const block=(from,to)=>page.slice(page.indexOf(from),page.indexOf(to,page.indexOf(from)));
function fixture(){
  const user={id:"a",email:"a@example.invalid"};
  const session={user,access_token:"local"};
  const calls=[],tasks=[];
  const client={auth:{
    getSession:async()=>({data:{session}}),
    getUser:async()=>({data:{user}})
  }};
  const ctx=vm.createContext({
    location:{hash:""},URLSearchParams,signingIn:false,recovering:false,
    currentUser:null,currentBusiness:null,ownerBusinesses:[],businessItems:[],businessCategories:[],
    showView:view=>calls.push(view),showMessage:()=>assert.fail("unexpected error"),
    setTimeout:f=>tasks.push(f),getPendingOwnerConfirmationEmail:()=>"",
    getPendingOwnerConfirmationName:()=>"Pending",
    upsertOwnerProfile:async()=>calls.push("profile"),
    activateDashboard:async()=>calls.push("dashboard")
  });
  vm.runInContext(block("let ownerEpoch=", "const PUBLISHER_REFERRAL_STORAGE_KEY"),ctx);
  return {ctx,client,calls,user,tasks,restore:()=>{ctx.scheduleOwnerRestore(client);return tasks.shift()()}};
}
test("Ordinary owner restoration is read-only and requires server identity",async()=>{
  const {client,calls,restore}=fixture();
  await restore();
  assert.deepEqual(calls,["dashboard"]);
  client.auth.getUser=async()=>({data:{user:{id:"b"}}});
  await restore();
  assert.deepEqual(calls,["dashboard","login"]);
});
test("Logout invalidates delayed owner verification",async()=>{
  const {ctx,client,calls,user,restore}=fixture();
  const pending=Promise.withResolvers();
  client.auth.getUser=()=>pending.promise;
  const result=restore();
  await Promise.resolve();
  ctx.resetOwnerSession();
  pending.resolve({data:{user}});
  await result;
  assert.deepEqual(calls,["login"]);
});
test("Registration completion is limited to the pending account",async()=>{
  const {ctx,calls,user,restore}=fixture();
  ctx.getPendingOwnerConfirmationEmail=()=>"other@example.invalid";
  await restore();
  ctx.getPendingOwnerConfirmationEmail=()=>user.email;
  await restore();
  assert.deepEqual(calls,["dashboard","profile","dashboard"]);
});
test("A stale business query cannot repopulate the dashboard after logout",async()=>{
  const {ctx,calls,user}=fixture();
  const pending=Promise.withResolvers();
  ctx.loadAuth=async()=>({});
  ctx.fetchOwnerBusinesses=()=>pending.promise;
  vm.runInContext(block("async function activateDashboard(user,epoch)", "const BRAND_BUCKET"),ctx);
  const result=ctx.activateDashboard(user,0);
  await Promise.resolve();
  ctx.resetOwnerSession();
  pending.resolve([{id:"old-business"}]);
  await result;
  assert.equal(ctx.currentUser,null);
  assert.equal(ctx.ownerBusinesses.length,0);
  assert.deepEqual(calls,["login"]);
});
