"use strict";

const crypto = require("node:crypto");
const SUPABASE_URL = process.env.STORENEST_SUPABASE_URL || "https://cypbjzbagezdelmemuhb.supabase.co";
const PUBLISHABLE_KEY = process.env.STORENEST_SUPABASE_PUBLISHABLE_KEY || "sb_publishable_8W8zyYtggQMWoFlnxrzoVA_BUKjQ9va";
const {loginOrigin, acceptsRedirect} = require("./origin.cjs");

function respond(res, code, message, failure="authorization") {
  res.setHeader("Referrer-Policy","no-referrer");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
  return res.status(code).send('<!doctype html><title>StoreNest Facebook</title><p>' + message + '</p><p><a href="/business-owner.html?fb_error=' + failure + '#facebook">Return to StoreNest</a></p>');
}
function digest(state) { return crypto.createHash("sha256").update(state).digest("hex"); }
async function rpc(name, values, key) {
  const r = await fetch(SUPABASE_URL + "/rest/v1/rpc/" + name, {
    method: "POST", redirect:"error",
    headers: {"apikey":key, "Authorization":"Bearer "+key, "Content-Type":"application/json"},
    body:JSON.stringify(values),signal:AbortSignal.timeout(10000)
  });
  if (!r.ok) throw new Error("Database request failed ("+r.status+")");
  return r.json();
}
module.exports = async function facebookCallback(req,res) {
  if(req.method!=="GET") return respond(res,405,"Method not allowed.");
  if(!process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY) {
    return respond(res,503,"Facebook authorization is not enabled yet.");
  }
  const site = loginOrigin(req.headers);
  if (!site) return respond(res,403,"Unapproved StoreNest domain.");
  const state = req.query?.state;
  const cookieMatch = /(?:^|;\s*)storenest_fb_oauth=([a-f0-9]{64})(?:\.(add)|\.([a-f0-9-]{36})\.([a-f0-9-]{36})\.([0-9]{1,40}))?(?:;|$)/.exec(req.headers?.cookie || "");
  res.setHeader("Set-Cookie","storenest_fb_oauth=; Path=/api/facebook/oauth; Max-Age=0; HttpOnly; Secure; SameSite=Lax");
  const code = req.query?.code;
  if(typeof state!=="string" || !/^[a-f0-9]{64}$/.test(state) || !cookieMatch || cookieMatch[1]!==state ||
     typeof code!=="string" || code.length>2048 || !code) {
    return respond(res,400,"Facebook authorization was cancelled or invalid.");
  }
  const key = process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
  const hash = digest(cookieMatch.slice(1).filter(Boolean).join("."));
  let stage = "authorization check";
  try {
    const valid = await rpc("facebook_oauth_validate", {p_state_hash:hash},key);
    if (valid !== true) return respond(res,400,"Facebook authorization expired or was already used.");
    // Credential retrieval is restricted to server-side service-role callers.
    stage = "configuration lookup";
    const credentialRows = await rpc("facebook_oauth_credentials",{},key);
    const config = Array.isArray(credentialRows) ? credentialRows[0] : credentialRows;
    if (!config?.meta_app_id || !config?.meta_app_secret || !acceptsRedirect(config.oauth_redirect_url)) {
      throw new Error("Meta configuration unavailable");
    }
    stage = "Facebook token exchange";
    const tokenResponse = await fetch("https://graph.facebook.com/v23.0/oauth/access_token",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
      headers:{"Content-Type":"application/x-www-form-urlencoded"},
      body:new URLSearchParams({
        client_id:config.meta_app_id,
        client_secret:config.meta_app_secret,
        redirect_uri:site+"/api/facebook/oauth/callback",
        code
      }).toString()
    });
    if(!tokenResponse.ok) return respond(res,400,"Facebook could not authorize this request.");
    const token = await tokenResponse.json();
    if(typeof token.access_token!=="string") return respond(res,400,"Facebook returned no authorization.");
    stage = "account verification";
    const me = await fetch("https://graph.facebook.com/v23.0/me?fields=id",{
      headers:{Authorization:"Bearer "+token.access_token},redirect:"error",signal:AbortSignal.timeout(10000)
    });
    if(!me.ok) return respond(res,400,"Facebook could not verify the account.");
    const account = await me.json();
    if (!/^[0-9]{1,40}$/.test(account?.id || "")) return respond(res,400,"Facebook returned an invalid account.");
    const [,,adding,business,user,pageId] = cookieMatch;
    const owner = {p_business_id:business,p_user_id:user};
    let selected;
    if (business) {
      stage = "checking the saved Page";
      const [previous] = await rpc("facebook_page_server_context",owner,key);
      if (!previous?.access_token || (previous.selected_page_id || "0")!==pageId)
        return respond(res,409,"Your saved connection changed. Refresh StoreNest before retrying.");
      if (pageId!=="0") {
        const pages = await require("./pages.cjs").managedPages(token.access_token);
        selected = pages.find(page=>page.id===pageId);
        if (!selected) return respond(res,403,"The saved Page was not accessible. The existing connection was left unchanged. Include that Page when authorizing Facebook.");
      }
    }
    stage = "saving the connection";
    const saved = await rpc(adding ? "facebook_owner_add" : "facebook_oauth_finish",{
      p_state_hash:hash,p_fb_user_id:String(account.id),p_access_token:token.access_token
    },key);
    if (adding && saved==="duplicate") {
      res.setHeader("Location","/business-owner.html?fb_error=duplicate#facebook");
      return res.status(303).send("");
    }
    if (adding ? saved !== "added" : saved !== true) throw Error("Save not confirmed");
    // The existing reauthorization trigger clears the selection. Restore only a verified Page.
    if (selected) {
      stage = "restoring the Page";
      const restored = await rpc("facebook_page_server_select",{
        ...owner,p_page_id:selected.id,p_page_name:selected.name
      },key).catch(()=>false);
      if (restored!==true) return respond(res,409,"Authorization saved. Choose your Page again in StoreNest.","page");
    }
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Location","/business-owner.html#facebook");
    return res.status(303).send("");
  } catch(error) {
    console.warn("Facebook OAuth callback rejected", {stage,reason:error.message?.startsWith("Database request failed")?"database":"provider"});
    return respond(res,400,"Facebook connection could not be confirmed during " + stage + ". Return to StoreNest and refresh the status.",stage==="saving the connection"?"persistence":"authorization");
  }
};
