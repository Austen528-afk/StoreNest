"use strict";
const {createHash} = require("node:crypto");
const permissions = require("./permissions.cjs");

const validPage = value => typeof value==="string" && /^[0-9]{1,40}$/.test(value);
const postId = (page,value) => validPage(page) && typeof value==="string" &&
  /^[0-9]{1,40}_[0-9]{1,40}$/.test(value) && value.split("_")[0]===page;
const first = data => Array.isArray(data) ? data[0] : data;
const conflict = {error:"refresh_required"};
const pending = {error:"outcome_unknown"};

function describe(row,itemId,PAGE) {
  const published = ["published","removing","deleted"].includes(row.phase);
  return {itemId,pageId:PAGE,version:row.version,format:row.format,phase:row.phase,published,
    url:published && postId(PAGE,row.post) ? "https://www.facebook.com/"+PAGE+"/posts/"+row.post.split("_")[1] : null};
}

const formats=["standard","premium"];
function content(item,owner,format,itemId,BUSINESS) {
  if (typeof item?.slug!=="string" || !/^[a-z0-9][a-z0-9-]{0,127}$/.test(item.slug) || typeof item.name!=="string" || !item.name.trim() ||
      item.price==null || !Number.isFinite(Number(item.price)) || Number(item.price)<0) return;
  const media=Array.isArray(item.media) ? item.media : [];
  const url=media.map(m=>typeof m==="string" ? m : m?.url)
    .find(u=>typeof u==="string" && !/\.(mp4|mov|webm)([?#]|$)/i.test(u)) || item.image;
  const prefix = "https://cypbjzbagezdelmemuhb.supabase.co/storage/v1/object/public/storenest-product-media/"+owner+"/"+BUSINESS+"/";
  if (typeof url!=="string" || !url.startsWith(prefix) ||
      !/^[\w-]{1,200}\.(?:jpe?g|png)$/i.test(url.slice(prefix.length))) return;
  // Bind confirmation to the current catalogue values and the link-post format.
  // Neither the destination nor any Open Graph overrides come from the browser.
  const path="/shop/"+item.slug+"/"+itemId+(format==="standard" ? "?format=standard" : "");
  const price=require("./listing-price.cjs")(item);
  const description=item.description?.trim() || "";
  const details=[format,path,item.name,price,description,url];
  const {origin}=require("./origin.cjs");
  const message=[item.name+" · "+price,description].filter(Boolean).join("\n\n");
  return {link:origin+path,message,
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
function matches(data,id,PAGE) {
  return postId(PAGE,id) && data?.id===id && data.from?.id===PAGE && data.is_published===true;
}

// Never follow a provider URL with our bearer token. Exhaust bounded cursor
// pages on the selected Page only. A partial or inconsistent read is unknown.
async function listedOnPage(PAGE,token,id,edge) {
  const seen=new Set();
  let cursor="";
  for (let page=0;page<10;page++) {
    const after=cursor ? "&after="+encodeURIComponent(cursor) : "";
    const feed=await graph(token,PAGE+"/"+edge+"?fields=id&limit=100"+after);
    const entries=feed.data?.data;
    if (!Array.isArray(entries) || !entries.every(entry=>postId(PAGE,entry?.id))) return null;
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
  const checking=action==="checkRemoval";
  const removing=checking || action==="remove";
  const listing=action==="publications";
  if (readOnly && !listing) return {error:"read_only"};
  const {businessId:BUSINESS,pageId:PAGE,itemId}=body;
  if (listing && body.catalogue===true) {
    const rows=await rpc("facebook_catalogue_status",{p_business:BUSINESS,p_owner:owner});
    if (!Array.isArray(rows) || rows.some(r=>!validPage(r.page) || r.page!==rows[0].page ||
        (readOnly && r.page!==readOnly))) return {error:"status_unavailable"};
    return {records:rows.map(r=>({...describe(r,r.item,r.page),eligible:r.eligible===true}))};
  }
  const display=row=>describe(row,itemId,PAGE);
  if (!validPage(PAGE) || (readOnly && PAGE!==readOnly) || typeof itemId!=="string" ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(itemId))
    return listing ? {eligible:false} : {error:"listing_unavailable"};
  const params={p_business:BUSINESS,p_owner:owner,p_item:itemId,p_page:PAGE};
  let row;
  async function step(action,post=null) {
    const next=await rpc("facebook_manual_step",{...params,p_action:action,p_post:post,
      p_version:row?.version || null,p_authorized:row?.stamp || null});
    if (!next?.version) return false;
    row=next;
    return true;
  }
  if (!await step("status")) return listing ? {eligible:false} : {error:"listing_unavailable"};
  // The authenticated preview must never reconcile or archive a post.
  if (readOnly) return display(row);
  // A durable DELETE acknowledgement needs only the guarded archive transition.
  // A stale version or changed connection must never clear a replacement post.
  async function finishRemoval() {
    if (!postId(PAGE,row.post)) return conflict;
    const cleared=await rpc("facebook_manual_confirm_absent",{...params,
      p_version:row.version,p_post:row.post,p_authorized:row.stamp});
    if (!cleared) {
      if (listing && await step("status") && row.phase!=="deleted") return display(row);
      return conflict;
    }
    if (cleared.phase!=="unpublished" || cleared.post!==null || !cleared.version) return conflict;
    return {...display({...cleared,format:row.format}),removal:"confirmed"};
  }
  if (listing && row.phase!=="deleted" &&
      !(body.reconcile===true && ["published","removing"].includes(row.phase))) return display(row);
  // Old photo dashboards omit the selected format. Never translate a legacy
  // request into a v2 reservation or retry it with the latest ledger version.
  if (removing && (!formats.includes(row.format) || body.format===undefined))
    return {error:"publisher_update_required"};
  // Check the same snapshot as Remove without reserving, reconciling or acknowledging.
  if (checking) {
    if (row.version!==body.version) return {error:"version_changed"};
    if (row.phase!=="published") return {error:"phase_changed"};
    if (row.format!==body.format) return {error:"format_changed"};
    if (!postId(PAGE,row.post)) return {error:"post_unverified"};
  }
  const allowed={checkRemoval:["published"],setFormat:["unpublished"],publish:["unpublished"],remove:["published"],verifyPost:["checking","deleted","removing"]};
  if (!listing && (row.version!==body.version || !allowed[action]?.includes(row.phase))) return conflict;
  if (["setFormat","publish","remove","checkRemoval"].includes(action)) {
    if (!formats.includes(body.format) || !formats.includes(row.format)) return conflict;
    if (action==="setFormat") {
      // Same owner, current grant, product and version checks as publication.
      if (!await step("select_"+body.format+"_v2") || row.format!==body.format) return conflict;
      return display(row);
    }
    if (row.format!==body.format) return conflict;
  }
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
      const format=body.format;
      if (!await step("publish_"+format+"_v2")) return conflict;
      const product=row.format===format && content(row.product,owner,format,itemId,BUSINESS);
      if (!product || product.digest!==body.digest) {
        await step("cancel");
        return {error:"product_changed"};
      }
      // Native photos open Facebook's viewer. Use link cards for both formats.
      const payload={link:product.link};
      if (format==="standard") payload.message=product.message;
      const response=await graph(token,PAGE+"/feed","POST",
        new URLSearchParams({...payload,published:"true"}));
      if (response.rejected) {
        if (!await step("cancel")) return pending;
        return {error:response.code===190?"access_required":"meta_rejected"};
      }
      // Only an unambiguous feed response can complete the reservation.
      const id=response.data?.id;
      if (response.data?.post_id!=null || response.data?.success===false) return pending;
      if (!postId(PAGE,id) || !await step("record",id)) return pending;
    }
    if (!postId(PAGE,row.post)) return pending;
    if (removing) {
      const before=await inspect(token,row.post);
      if (!matches(before.data,row.post,PAGE)) return {error:"post_unverified"};
      if (checking) return {...display(row),removal:"checked"};
      const target=row.post, version=row.version;
      if (!await step("remove_v2")) return conflict;
      // Delete only the Page post inspected for this confirmation, after an
      // exclusive version change. A malformed success must never cause a write.
      if (row.phase!=="removing" || row.post!==target || row.version===version ||
          row.format!==body.format) return pending;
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
    if (row.phase==="checking" && matches(result.data,row.post,PAGE)) {
      if (!await step("verified")) return conflict;
    } else if (["published","removing"].includes(row.phase)) {
      if (matches(result.data,row.post,PAGE)) return row.phase==="published" ? display(row) : unconfirmed();

      // Only unacknowledged or external removals require independent evidence.
      const missing=result.status===400 && result.code===100 && result.sub===33 && !result.transient;
      if (!missing || await listedOnPage(PAGE,token,row.post,"posts")!==false) {
        console.info("Facebook removal verification", {reason:"unconfirmed",status:result.status ?? 0,
          code:Number.isInteger(result.code)?result.code:null,sub:Number.isInteger(result.sub)?result.sub:null});
        return unconfirmed();
      }
      if (await listedOnPage(PAGE,token,row.post,"published_posts")!==false)
        return unconfirmed();
      return await finishRemoval();
    }
    return display(row);
  } catch { return listing && row.phase!=="deleted" ? unconfirmed() : pending; }
};
