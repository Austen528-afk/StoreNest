"use strict";

const required = ["pages_show_list","pages_manage_posts","pages_read_engagement"];
const id = value => typeof value === "string" && /^\d{1,40}$/.test(value);
const strings = value => Array.isArray(value) && value.every(x=>typeof x==="string");

// Only fixed Graph reads. Never log URLs (debug_token includes input_token),
// follow paging links, or forward provider bodies/errors to the dashboard.
async function read(path, bearer) {
  try {
    const response = await fetch("https://graph.facebook.com/v23.0/"+path,{
      method:"GET", redirect:"error", cache:"no-store",
      headers:{Authorization:"Bearer "+bearer},signal:AbortSignal.timeout(6000)
    });
    const body = await response.json();
    if (response.ok && body && !body.error) return {body};
    if (body?.error?.code===190)
      return {failure:body.error.error_subcode===463?"expired":"invalid"};
  } catch {}
  return {failure:"unverified"};
}

async function inspect(token, config, type, pageId) {
  const {body} = await read("debug_token?input_token="+encodeURIComponent(token),
    config.meta_app_id+"|"+config.meta_app_secret);
  const data = body?.data;
  if (!data || (data.app_id!=null && String(data.app_id)!==String(config.meta_app_id)))
    return {status:"unverified"};
  if (data.is_valid===false && data.error?.code===190)
    return {status:data.error.error_subcode===463?"expired":"invalid"};
  const deadlines = [data.expires_at,data.data_access_expires_at].filter(v=>v!==undefined);
  if (deadlines.some(v=>!Number.isSafeInteger(v)||v<0||v>8640000000000)) return {status:"unverified"};
  const expires = Math.min(...deadlines.filter(Boolean));
  if (expires<=Date.now()/1000) return {status:"expired",expires};
  if (data.is_valid===false) return {status:"invalid"};
  if (!data.app_id || data.is_valid!==true || data.type!==type || data.expires_at===undefined ||
      (type==="PAGE" && data.profile_id!=null && String(data.profile_id)!==pageId))
    return {status:"unverified"};
  return {status:"valid",expires:Number.isFinite(expires)?expires:0,data};
}

function scope(data, name, pageId) {
  if (!strings(data.scopes)) return "unverified";
  if (!data.scopes.includes(name)) return "missing";
  if (data.granular_scopes!==undefined) {
    if (!Array.isArray(data.granular_scopes)) return "unverified";
    for (const item of data.granular_scopes) {
      if (!item?.scope) return "unverified";
      if (item.scope!==name || item.target_ids===undefined || !pageId) continue;
      if (!Array.isArray(item.target_ids) || !item.target_ids.every(id)) return "unverified";
      if (!item.target_ids.includes(pageId)) return "missing";
    }
  }
  return "granted";
}

module.exports = async function check(record, config, onReady) {
  const token = record.access_token, pageId = record.selected_page_id;
  const result = {
    permissions:Object.fromEntries(required.map(k=>[k,"unverified"])),
    account:"unverified",page:pageId?"unverified":"not_selected",
    pageToken:"unverified",task:"unverified",read:"unverified",ready:false
  };
  if (!config?.meta_app_id || !config.meta_app_secret) return result;
  const user = await inspect(token,config,"USER",pageId);
  result.account = user.status;
  result.accountExpires = user.expires;
  if (user.status!=="valid") {
    if (user.status==="expired") for (const k of required) result.permissions[k]="expired";
    return result;
  }
  const grants = await read("me/permissions?limit=100",token);
  if (grants.failure) {
    result.account = grants.failure;
    return result;
  }
  const list = grants.body.data;
  if (!Array.isArray(list) || !list.every(p=>typeof p?.permission==="string" && typeof p.status==="string")) return result;
  for (const name of required) {
    const rows = list.filter(p=>p.permission===name);
    if (!rows.length && !grants.body.paging?.next) result.permissions[name]="missing";
    if (rows.length!==1) continue;
    const value = rows[0].status;
    if (value==="declined") result.permissions[name]="missing";
    if (value==="expired") result.permissions[name]="expired";
    if (value==="granted") result.permissions[name]=scope(user.data,name,pageId);
  }
  if (!id(pageId)) return result;
  const pages = await read("me/accounts?fields=id,tasks,access_token&limit=100",token);
  if (pages.failure) {
    if (pages.failure!=="unverified") result.account=pages.failure;
    return result;
  }
  if (!Array.isArray(pages.body.data) || !pages.body.data.every(p=>id(p?.id))) return result;
  const page = pages.body.data.find(p=>p.id===pageId);
  if (!page) {
    if (!pages.body.paging?.next) result.page="missing";
    return result;
  }
  result.page="granted";
  if (strings(page.tasks)) result.task=page.tasks.includes("CREATE_CONTENT")?"granted":"missing";
  if (typeof page.access_token!=="string" || !page.access_token) return result;
  const proof = await inspect(page.access_token,config,"PAGE",pageId);
  result.pageToken=proof.status;
  result.pageExpires=proof.expires;
  if (proof.status!=="valid") return result;
  const identity = await read("me?fields=id",page.access_token);
  if (identity.body?.id!==pageId) {
    result.pageToken=identity.failure || "invalid";
    return result;
  }
  for (const name of required.slice(1)) {
    if (result.permissions[name]==="granted") result.permissions[name]=scope(proof.data,name,pageId);
  }
  if (result.permissions.pages_read_engagement==="granted") {
    const posts = await read(pageId+"/posts?fields=id&limit=1",page.access_token);
    if (Array.isArray(posts.body?.data)) result.read="verified";
    if (["invalid","expired"].includes(posts.failure)) result.pageToken=posts.failure;
  }
  result.ready = result.task==="granted" && result.read==="verified" &&
    required.every(k=>result.permissions[k]==="granted");
  if (result.ready && onReady) onReady(page.access_token);
  return result;
};
