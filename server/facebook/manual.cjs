"use strict";
const {createHash} = require("node:crypto");
const permissions = require("./permissions.cjs");

// Initial acceptance only. The private ledger independently pins the owner and account.
const BUSINESS = "ffb63b63-ecd0-4c34-8136-50af201c1f68";
const ITEM = "8921b7dc-fa38-4a76-a2a9-ce12e2531bb9";
const PAGE = "1420850784453881";
const postId = value => typeof value==="string" && /^1420850784453881_[0-9]{1,40}$/.test(value);
const first = data => Array.isArray(data) ? data[0] : data;
const conflict = {error:"refresh_required"};
const pending = {error:"outcome_unknown"};

function display(row) {
  const published = ["published","removing","deleted"].includes(row.phase);
  return {itemId:ITEM,pageId:PAGE,version:row.version,phase:row.phase,published,
    url:published && postId(row.post) ? "https://www.facebook.com/"+PAGE+"/posts/"+row.post.split("_")[1] : null};
}

function content(item,owner) {
  if (!item?.slug || !item.name || item.price==null || !Number.isFinite(Number(item.price))) return;
  const media = item.media?.[0];
  const url = (typeof media==="string" ? media : media?.url) || item.image;
  const prefix = "https://cypbjzbagezdelmemuhb.supabase.co/storage/v1/object/public/storenest-product-media/"+owner+"/"+BUSINESS+"/";
  if (typeof url!=="string" || !url.startsWith(prefix) ||
      !/^[\w-]+\.(?:jpe?g|png)$/i.test(url.slice(prefix.length))) return;
  const link = new URL("https://storenest-eight.vercel.app/storefront.html");
  link.searchParams.set("slug",item.slug);
  link.searchParams.set("item",ITEM);
  const caption = [item.name+" · R"+Number(item.price).toFixed(2),item.description?.trim(),link.href]
    .filter(Boolean).join("\n\n");
  return {url,caption};
}

// A timed-out write may have succeeded. Never retry it, even after a cold start.
async function graph(token,path,method="GET",form) {
  try {
    const res = await fetch("https://graph.facebook.com/v23.0/"+path,{
      method,headers:{Authorization:"Bearer "+token},body:form,redirect:"error",
      signal:AbortSignal.timeout(8000),cache:"no-store"
    });
    const data = await res.json();
    if (res.ok && data && !data.error) return {data};
    return {transient:data?.error?.is_transient===true,code:data?.error?.code,sub:data?.error?.error_subcode,status:res.status,
      rejected:res.status>=400 && res.status<500 && !data?.error?.is_transient &&
        [10,100,190,200].includes(data?.error?.code)};
  } catch { return {}; }
}

async function inspect(token,id) {
  return graph(token,id+"?fields=id,from,is_published");
}
function matches(data,id) {
  return postId(id) && data?.id===id && data.from?.id===PAGE && data.is_published===true;
}

module.exports = async function manual(body,owner,rpc) {
  const action=body.action;
  const listing=action==="publications";
  if (body.businessId!==BUSINESS || (!listing && (body.itemId!==ITEM || body.pageId!==PAGE)))
    return listing ? {eligible:false} : {error:"outside_pilot"};
  const params={p_business:BUSINESS,p_owner:owner,p_item:ITEM,p_page:PAGE};
  let row;
  async function step(action,post=null) {
    const next=await rpc("facebook_manual_step",{...params,p_action:action,p_post:post,
      p_version:row?.version || null,p_authorized:row?.stamp || null});
    if (!next?.version) return false;
    row=next;
    return true;
  }
  if (!await step("status")) return listing ? {eligible:false} : {error:"outside_pilot"};
  if (listing) return display(row);
  const allowed={publish:["unpublished"],remove:["published"],verifyPost:["checking","deleted"]};
  if (row.version!==body.version || !allowed[action]?.includes(row.phase)) return conflict;
  const record=first(await rpc("facebook_page_server_context",{p_business_id:BUSINESS,p_user_id:owner}));
  if (!record?.access_token || record.selected_page_id!==PAGE) return {error:"access_required"};
  const config=first(await rpc("facebook_oauth_credentials",{}));
  let token;
  const check=await permissions(record,config,value=>{token=value});
  if (!check.ready || !token) return {error:"access_required"};

  try {
    if (action==="publish") {
      if (!await step("publish")) return conflict;
      const photo=content(row.product,owner);
      if (!photo || createHash("sha256").update(JSON.stringify([photo.caption,photo.url])).digest("hex")!==body.digest) {
        await step("cancel");
        return {error:"product_changed"};
      }
      const response=await graph(token,PAGE+"/photos","POST",new URLSearchParams({...photo,published:"true"}));
      if (response.rejected) {
        if (!await step("cancel")) return pending;
        return {error:response.code===190?"access_required":"meta_rejected"};
      }
      // A photo ID alone is not a post ID.
      const id=response.data?.post_id;
      if (!postId(id) || !await step("record",id)) return pending;
    }
    if (!postId(row.post)) return pending;
    if (action==="remove") {
      const before=await inspect(token,row.post);
      if (!matches(before.data,row.post)) return {error:"post_unverified"};
      if (!await step("remove")) return conflict;
      const response=await graph(token,row.post,"DELETE");
      if (response.rejected) {
        if (!await step("cancel")) return pending;
        return {error:"meta_rejected"};
      }
      if (response.data?.success!==true || !await step("ack")) return pending;
    }
    const result=await inspect(token,row.post);
    if (row.phase==="checking" && matches(result.data,row.post)) {
      if (!await step("verified")) return conflict;
    } else if (row.phase==="deleted") {
      // "deleted" means Meta acknowledged DELETE, not that absence was verified.
      // A failed GET, lost authorization or a partial feed cannot prove removal.
      const present=matches(result.data,row.post);
      const missing=result.status===400 && result.code===100 && result.sub===33 && !result.transient;
      const report=(reason)=>{
        // No raw provider payload, identifiers, query strings or credentials.
        console.info("Facebook removal verification", {reason,status:result.status ?? (result.data?200:0),
          code:Number.isInteger(result.code)?result.code:null,sub:Number.isInteger(result.sub)?result.sub:null});
        return {...display(row),removal:reason};
      };
      if (!missing && !present) return report("unconfirmed");
      if (present && action!=="verifyPost") return report("settling");
      const feed=await graph(token,PAGE+"/posts?fields=id&limit=100");
      const entries=feed.data?.data;
      if (!Array.isArray(entries) || !entries.every(entry=>postId(entry?.id))) return report("unconfirmed");
      const listed=entries.some(entry=>entry.id===row.post);
      if (present && listed) {
        // Never issue another DELETE on verification. Restore only the original
        // verified post, so removal requires a new owner confirmation.
        const confirmed=await rpc("facebook_manual_confirm_present",{...params,
          p_version:row.version,p_post:row.post,p_authorized:row.stamp});
        if (!confirmed) return report("settling");
        if (confirmed.phase!=="published" || confirmed.post!==row.post || !confirmed.version) return conflict;
        row=confirmed;
        return report("still_published");
      }
      if (!missing || listed || feed.data.paging?.next) return report("unconfirmed");
      if (!await step("absent")) return conflict;
    }
    return display(row);
  } catch { return pending; }
};
