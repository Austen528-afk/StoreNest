"use strict";
const { randomBytes, createHash } = require("node:crypto");
const BASE = process.env.STORENEST_SUPABASE_URL || "https://cypbjzbagezdelmemuhb.supabase.co";
const PUBLIC_KEY = process.env.STORENEST_SUPABASE_PUBLISHABLE_KEY || "sb_publishable_8W8zyYtggQMWoFlnxrzoVA_BUKjQ9va";
const {loginOrigin, acceptsRedirect} = require("./origin.cjs");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function reply(res,code,body){
 res.setHeader("Cache-Control","no-store");
 res.setHeader("X-Content-Type-Options","nosniff");
 return res.status(code).json(body);
}
module.exports = async function facebookStart(req,res) {
 const site=loginOrigin(req.headers);
 if (!site) return reply(res,403,{error:"unapproved_origin"});
 if (req.method==="GET") return reply(res,200,{available:Boolean(process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY && /^[0-9]{5,30}$/.test(process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID||""))});
 if (req.method!=="POST") return reply(res,405,{error:"method_not_allowed"});
 if(!process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY || !/^[0-9]{5,30}$/.test(process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID||""))
   return reply(res,503,{error:"facebook_server_not_ready"});
 if(!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"]||""))
   return reply(res,415,{error:"json_required"});
 let body=req.body;
 if(typeof body==="string"){try{body=JSON.parse(body)}catch{return reply(res,400,{error:"invalid_json"})}}
 if(!body || !UUID.test(body.businessId||"")) return reply(res,400,{error:"invalid_business"});
 const authHeader=req.headers.authorization||"";
 const match=/^Bearer ([a-zA-Z0-9._~+/=-]{20,16384})$/.exec(authHeader);
 if(!match)return reply(res,401,{error:"sign_in_required"});
 const state=randomBytes(32).toString("hex");
 try{
   let cookie=state;
   if (body.addAccount===true) {
     if (body.reauthorize===true) return reply(res,400,{error:"conflicting_intent"});
     // Binding intent into the hashed nonce prevents conversion to a primary login.
     cookie+=".add";
   }
   if(body.reauthorize===true){
     const pages=require("./pages.cjs");
     const key=process.env.STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY;
     const user=await pages.verifyUser(match[1],key);
     if(!user) return reply(res,401,{error:"sign_in_required"});
     const [record]=await pages.rpc("facebook_page_server_context",{p_user_id:user,p_business_id:body.businessId},key);
     if(!record?.access_token) return reply(res,403,{error:"facebook_authorization_required"});
     // Bind the owner and saved Page to the one-time DB state. Only the nonce goes to Meta.
     cookie+="."+body.businessId+"."+user+"."+(record.selected_page_id || "0");
   }
   const hash=createHash("sha256").update(cookie).digest("hex");
   const response=await fetch(BASE+"/rest/v1/rpc/facebook_oauth_begin",{
     method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
     headers:{"apikey":PUBLIC_KEY,"Authorization":"Bearer "+match[1],"Content-Type":"application/json"},
     body:JSON.stringify({p_business_id:body.businessId,p_state_hash:hash})
   });
   if(!response.ok)return reply(res,response.status===403?403:response.status===401?401:400,{error:"facebook_authorization_unavailable"});
   const data=await response.json();
   const config=Array.isArray(data)?data[0]:data;
   if(!config || !/^\d{5,30}$/.test(config.meta_app_id||"") || !acceptsRedirect(config.oauth_redirect_url))
     return reply(res,503,{error:"facebook_configuration_invalid"});
   const url=new URL("https://www.facebook.com/v23.0/dialog/oauth");
   url.searchParams.set("client_id",config.meta_app_id);
   url.searchParams.set("redirect_uri",site+"/api/facebook/oauth/callback");
   url.searchParams.set("response_type","code");
   url.searchParams.set("state",state);
   url.searchParams.set("config_id", process.env.STORENEST_FACEBOOK_LOGIN_CONFIG_ID);
   if(body.reauthorize===true) url.searchParams.set("auth_type","rerequest");
   res.setHeader("Set-Cookie","storenest_fb_oauth="+cookie+"; Path=/api/facebook/oauth; Max-Age=600; HttpOnly; Secure; SameSite=Lax");
   return reply(res,200,{authorization_url:url.toString()});
 }catch(_error){return reply(res,502,{error:"facebook_authorization_unavailable"})}
};
