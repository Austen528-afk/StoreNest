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
  if (item?.slug!=="dinos" || item.name!=="King Kota" || Number(item.price)!==25) return;
  const media = item.media?.[0];
  const url = (typeof media==="string" ? media : media?.url) || item.image;
  const prefix = "https://cypbjzbagezdelmemuhb.supabase.co/storage/v1/object/public/storenest-product-media/"+owner+"/"+BUSINESS+"/";
  if (typeof url!=="string" || !url.startsWith(prefix) ||
      !/^[\w-]+\.(?:jpe?g|png)$/i.test(url.slice(prefix.length))) return;
  // Bind confirmation to the current catalogue values and the link-post format.
  // Neither the destination nor any Open Graph overrides come from the browser.
  const path="/shop/"+item.slug+"/"+ITEM;
  const details=["feed",path,item.name,"R"+Number(item.price).toFixed(2),item.description?.trim() || "",url];
  return {link:require("./origin.cjs").origin+path,
    digest:createHash("sha256").update(JSON.stringify(details)).digest("hex")};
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
      rejected:data?.id==null && data?.post_id==null && data?.success!==true && res.status>=400 && res.status<500 && !data?.error?.is_transient &&
        [10,100,190,200].includes(data?.error?.code)};
  } catch { return {}; }
}

async function inspect(token,id) {
  return graph(token,id+"?fields=id,from,is_published");
}
function matches(data,id) {
  return postId(id) && data?.id===id && data.from?.id===PAGE && data.is_published===true;
}

// Never follow a provider URL with our bearer token. Exhaust bounded cursor
// pages on the selected Page only. A partial or inconsistent read is unknown.
async function listedOnPage(token,id,edge) {
  const seen=new Set();
  let cursor="";
  for (let page=0;page<10;page++) {
    const after=cursor ? "&after="+encodeURIComponent(cursor) : "";
    const feed=await graph(token,PAGE+"/"+edge+"?fields=id&limit=100"+after);
    const entries=feed.data?.data;
    if (!Array.isArray(entries) || !entries.every(entry=>postId(entry?.id))) return null;
    if (entries.some(entry=>entry.id===id)) return true;
    const paging=feed.data.paging;
    if (paging===undefined) return false;
    if (!paging || typeof paging!=="object" || Array.isArray(paging)) return null;
    if (!("next" in paging)) return false;
    cursor=paging.cursors?.after;
    if (typeof paging.next!=="string" || !paging.next || typeof cursor!=="string" ||
        !cursor || cursor.length>2048 || seen.has(cursor)) return null;
    seen.add(cursor);
  }
  return null;
}

module.exports = async function manual(body,owner,rpc,readOnly=false) {
  const action=body.action;
  const listing=action==="publications";
  if (readOnly && !listing) return {error:"read_only"};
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
  // The authenticated preview must never reconcile or archive a post.
  if (readOnly) return display(row);
  // A durable DELETE acknowledgement needs only the guarded archive transition.
  // A stale version or changed connection must never clear a replacement post.
  async function finishRemoval() {
    if (!postId(row.post)) return conflict;
    const cleared=await rpc("facebook_manual_confirm_absent",{...params,
      p_version:row.version,p_post:row.post,p_authorized:row.stamp});
    if (!cleared) {
      if (listing && await step("status") && row.phase!=="deleted") return display(row);
      return conflict;
    }
    if (cleared.phase!=="unpublished" || cleared.post!==null || !cleared.version) return conflict;
    return {...display(cleared),removal:"confirmed"};
  }
  if (listing && row.phase!=="deleted" &&
      !(body.reconcile===true && ["published","removing"].includes(row.phase))) return display(row);
  const allowed={publish:["unpublished"],remove:["published"],verifyPost:["checking","deleted","removing"]};
  if (!listing && (row.version!==body.version || !allowed[action]?.includes(row.phase))) return conflict;
  const unconfirmed=()=>({...display(row),removal:"unconfirmed"});
  const denied=()=>listing ? unconfirmed() : {error:"access_required"};
  try {
    if (row.phase==="deleted") return await finishRemoval();
    const record=first(await rpc("facebook_page_server_context",{p_business_id:BUSINESS,p_user_id:owner}));
    if (!record?.access_token || record.selected_page_id!==PAGE) return denied();
    const config=first(await rpc("facebook_oauth_credentials",{}));
    let token;
    const check=await permissions(record,config,value=>{token=value});
    if (!check.ready || !token) return denied();

    if (action==="publish") {
      // The older photo publisher shares this ledger. Only the feed handler
      // can reserve a new post. Never retry with the legacy action.
      if (!await step("publish_feed_v1")) return conflict;
      const product=content(row.product,owner);
      if (!product || product.digest!==body.digest) {
        await step("cancel");
        return {error:"product_changed"};
      }
      const response=await graph(token,PAGE+"/feed","POST",new URLSearchParams({link:product.link,published:"true"}));
      if (response.rejected) {
        if (!await step("cancel")) return pending;
        return {error:response.code===190?"access_required":"meta_rejected"};
      }
      // Feed returns a Page-scoped id. Never substitute a photo or conflicting ID.
      const id=response.data?.id;
      if (response.data?.post_id!=null || response.data?.success===false) return pending;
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
      if (response.data!==true && response.data?.success!==true) return pending;
      if (!await step("ack") || row.phase!=="deleted") return pending;
      return await finishRemoval();
    }
    const result=await inspect(token,row.post);
    if (row.phase==="checking" && matches(result.data,row.post)) {
      if (!await step("verified")) return conflict;
    } else if (["published","removing"].includes(row.phase)) {
      if (matches(result.data,row.post)) return row.phase==="published" ? display(row) : unconfirmed();

      // Only unacknowledged or external removals require independent evidence.
      const missing=result.status===400 && result.code===100 && result.sub===33 && !result.transient;
      if (!missing || await listedOnPage(token,row.post,"posts")!==false) {
        console.info("Facebook removal verification", {reason:"unconfirmed",status:result.status ?? 0,
          code:Number.isInteger(result.code)?result.code:null,sub:Number.isInteger(result.sub)?result.sub:null});
        return unconfirmed();
      }
      if (await listedOnPage(token,row.post,"published_posts")!==false)
        return unconfirmed();
      return await finishRemoval();
    }
    return display(row);
  } catch { return listing && row.phase!=="deleted" ? unconfirmed() : pending; }
};
