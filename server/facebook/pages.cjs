"use strict";

// Page access tokens never cross this boundary. Return only display fields, never raw Graph responses.
const SUPABASE = process.env.STORENEST_SUPABASE_URL || "https://cypbjzbagezdelmemuhb.supabase.co";
const SERVICE_KEY = () => process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
const ID = /^[0-9]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function reply(res, status, body) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  return res.status(status).json(body);
}
async function rpc(name, params, key) {
  const response = await fetch(SUPABASE + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: {"apikey": key, "Authorization": "Bearer " + key, "Content-Type": "application/json"},
    body: JSON.stringify(params), redirect: "error", signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) {
    const error = new Error("database_request_failed");
    error.status = response.status;
    throw error;
  }
  return response.json();
}
async function verifyUser(token, key) {
  const response = await fetch(SUPABASE + "/auth/v1/user", {
    headers: {"apikey": key, "Authorization": "Bearer " + token},
    redirect: "error", signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) return null;
  const user = await response.json();
  return UUID.test(user?.id || "") ? user.id : null;
}
function portrait(entity,token) {
  const picture = entity?.picture?.data;
  if (!picture?.url || picture.is_silhouette || typeof picture.url !== "string") return {};
  try {
    const url = new URL(picture.url);
    if (url.protocol !== "https:" || url.username || url.password || url.port ||
        !/\.(fbcdn\.net|fbsbx\.com)$/.test(url.hostname) ||
        decodeURIComponent(url.href).includes(token) || /access_token|appsecret_proof/i.test(decodeURIComponent(url.href))) return {};
    return {picture:url.href};
  } catch { return {}; }
}
async function graphError(response,fallback) {
  const payload = await response.json().catch(()=>null);
  return new Error(payload?.error?.code === 190 ? "authorization_expired" : fallback);
}
async function managedPages(userToken, paginate=false) {
  const data=[];
  let after="";
  for (let i=0;i<10;i++) {
    const response = await fetch("https://graph.facebook.com/v23.0/me/accounts?fields=id,name,picture.type(small)&limit=100"+after, {
      headers: {"Authorization": "Bearer " + userToken},
      redirect: "error", signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      const error = await graphError(response,"facebook_pages_unavailable");
      error.status = response.status;
      throw error;
    }
    const payload = await response.json();
    if (!Array.isArray(payload?.data)) throw new Error("facebook_page_list_incomplete");
    data.push(...payload.data);
    if (!payload.paging?.next) break;
    const cursor=payload.paging.cursors?.after;
    if (!paginate || !cursor || i===9) throw new Error("facebook_page_list_incomplete");
    // Keep the Graph origin fixed, even when the provider supplies a next URL.
    after="&after="+encodeURIComponent(cursor);
  }
  const unique = new Set();
  return data.filter(page => {
    if (!ID.test(page?.id || "") || typeof page?.name !== "string" ||
        page.name.trim().length < 1 || page.name.length > 200 || unique.has(page.id)) return false;
    unique.add(page.id);
    return true;
  }).map(page => ({id: page.id, name: page.name,...portrait(page,userToken)}));
}
module.exports = async function facebookPages(req, res, readOnlyPage = null) {
  if (req.method !== "POST") return reply(res,405,{error:"method_not_allowed"});
  const key = SERVICE_KEY();
  if (!key) return reply(res,503,{error:"facebook_server_not_ready"});
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers?.["content-type"] || "")) {
    return reply(res,415,{error:"json_required"});
  }
  const header = req.headers?.authorization || "";
  const bearer = /^Bearer ([a-zA-Z0-9._~+/=-]{20,16384})$/.exec(header);
  if (!bearer) return reply(res,401,{error:"sign_in_required"});
  const body = req.body;
  if (!body || !UUID.test(body.businessId || "") || !["accounts","accountPages","list","select","profile","disconnect","permissions","publications","setFormat","publish","remove","checkRemoval","verifyPost"].includes(body.action)) {
    return reply(res,400,{error:"invalid_request"});
  }
  if (body.action === "select" && !ID.test(body.pageId || "")) {
    return reply(res,400,{error:"invalid_page"});
  }
  try {
    const userId = await verifyUser(bearer[1], key);
    if (!userId) return reply(res,401,{error:"sign_in_required"});
    if (readOnlyPage && !["profile","list","permissions","publications"].includes(body.action))
      return reply(res,403,{error:"read_only"});
    if (body.action==="accounts" || body.action==="accountPages") {
      const listing = body.action==="accounts";
      if (!listing && (typeof body.accountId!=="string" || !ID.test(body.accountId)))
        return reply(res,400,{error:"invalid_account"});
      const records=await rpc("facebook_owner_accounts",{
        p_user_id:userId,p_business_id:body.businessId,p_account:listing ? null : body.accountId
      },key);
      if (listing) return reply(res,200,{accounts:records.map(r=>r.account_id).filter(id=>ID.test(id))});
      const record=records.find(r=>r.account_id===body.accountId);
      if (!record?.access_token) return reply(res,403,{error:"account_unavailable"});
      const profile=await fetch("https://graph.facebook.com/v23.0/me?fields=id,name",{
        headers:{Authorization:"Bearer "+record.access_token},redirect:"error",signal:AbortSignal.timeout(10000)
      });
      if (!profile.ok) throw await graphError(profile,"profile_unavailable");
      const person=await profile.json();
      if (person.id!==body.accountId || typeof person.name!=="string" || !person.name.trim())
        return reply(res,403,{error:"account_unavailable"});
      const pages=await managedPages(record.access_token,true);
      return reply(res,200,{name:person.name,pages:pages.map(({id,name})=>({id,name}))});
    }
    if (["publications","setFormat","publish","remove","checkRemoval","verifyPost"].includes(body.action)) {
      const result = await require("./manual.cjs")(body,userId,(name,params)=>rpc(name,params,key),Boolean(readOnlyPage));
      return reply(res,result.error ? 409 : 200,result);
    }
    if (body.action === "disconnect") {
      const cleared = await rpc("facebook_server_disconnect",{
        p_business_id:body.businessId,p_user_id:userId
      },key);
      if (cleared !== true) throw Error("disconnect_failed");
      return reply(res,200,{disconnected:true});
    }
    const rows = await rpc("facebook_page_server_context", {
      p_business_id:body.businessId, p_user_id:userId
    },key);
    const record = Array.isArray(rows) ? rows[0] : rows;
    if (!record?.access_token) return reply(res,403,{error:"facebook_authorization_required"});
    if (readOnlyPage && record.selected_page_id!==readOnlyPage)
      return reply(res,403,{error:"outside_pilot"});
    if (body.action === "permissions") {
      const credentials = await rpc("facebook_oauth_credentials",{},key);
      const config = Array.isArray(credentials) ? credentials[0] : credentials;
      return reply(res,200,await require("./permissions.cjs")(record,config));
    }
    if (body.action === "profile") {
      const profile = await fetch("https://graph.facebook.com/v23.0/me?fields=id,name,picture.type(small)", {
        headers: {Authorization:"Bearer " + record.access_token},
        redirect:"error", signal:AbortSignal.timeout(10000)
      });
      if (!profile.ok) throw await graphError(profile,"profile_unavailable");
      const account = await profile.json();
      if (!ID.test(account?.id || "") || typeof account.name !== "string" ||
          !account.name.trim() || account.name.length > 200)
        return reply(res,502,{error:"profile_unavailable"});
      return reply(res,200,{name:account.name,...portrait(account,record.access_token)});
    }
    const pages = await managedPages(record.access_token);
    if (body.action === "list") {
      return reply(res,200,{pages:readOnlyPage ? pages.filter(page=>page.id===readOnlyPage) : pages,selectedPageId:record.selected_page_id || null});
    }
    const selected = pages.find(page => page.id === body.pageId);
    if (!selected) return reply(res,403,{error:"page_not_authorized"});
    const stored = await rpc("facebook_page_server_select",{
      p_business_id:body.businessId, p_user_id:userId,
      p_page_id:selected.id, p_page_name:selected.name
    },key);
    if (stored !== true) throw new Error("selection_not_saved");
    return reply(res,200,{selectedPage:{id:selected.id,name:selected.name}});
  } catch (error) {
    // No token or response body is ever logged.
    console.warn("Facebook Page operation failed", {reason:error.message === "facebook_page_list_incomplete"?"pagination":"upstream"});
    if (error.message === "authorization_expired") return reply(res,403,{error:"authorization_expired"});
    const reason = {disconnect:"disconnect_failed",select:"selection_failed",profile:"profile_unavailable"};
    return reply(res,502,{error:reason[body.action] || "facebook_pages_unavailable"});
  }
};

module.exports.verifyUser = verifyUser;
module.exports.managedPages = managedPages;
module.exports.rpc = rpc;
