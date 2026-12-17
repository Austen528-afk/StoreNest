(() => {
  "use strict";
  const byId = id => document.getElementById(id);
  const root = byId("fbProducts");
  if (!root) return;
  const panel = byId("socialMediaPlatformsDashboard");
  const picker = byId("businessSelect");
  const dialog = byId("fpDialog");
  const post = byId("fpPost");
  const list = byId("fpList");
  const state = byId("fpState");
  const filters = [...root.querySelectorAll("[data-filter]")];
  let revision = 0, store = null, products = [], filter = "all", generation = null;
  let subscription, client, signedOut = false;

  function make(tag, text, cls) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }

  const confirmBox=byId("fpConfirm"), notice=byId("fpNotice");
  let busy=false, unavailable=false, feedbackItem=null;
  const errors={
    version_changed:"The saved publication version changed. Refresh listings.",
    phase_changed:"This post is no longer in the published state. Refresh listings.",
    format_changed:"The saved advertisement format changed. Refresh listings.",
    sign_in_required:"Sign in again to check this post.",
    read_only:"Removal is unavailable on this read-only dashboard.",
    invalid_request:"The publisher did not recognize this request. Reload the dashboard.",
    access_required:"Check permissions and Page access before continuing.",
    refresh_required:"The publication status or product changed. Refresh listings and review the current post.",
    publisher_update_required:"This dashboard and Facebook publisher are out of sync. Open the latest StoreNest business dashboard before removing a post.",
    product_changed:"Product details changed or the photo is unavailable. Refresh and preview again.",
    meta_rejected:"Facebook rejected the request. Check permissions and review the product.",
    post_unverified:"Could not verify the saved Facebook post. Nothing was removed.",
    listing_unavailable:"Check the selected business, Facebook Page and listing eligibility."
  };
  async function manual(action,extra={},valid) {
    const businessId=picker.value;
    const {data:{session}}=await client.auth.getSession();
    if (!session?.access_token || !valid()) throw Error();
    const response=await fetch("/api/facebook/pages",{
      method:"POST",cache:"no-store",redirect:"error",
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+session.access_token},
      body:JSON.stringify({action,businessId,...extra})
    });
    const result=await response.json();
    if (!response.ok || result.error) throw Error(result.error);
    return result;
  }
  function verifiedPage(row) {
    const selected=byId("fbSelected");
    return !selected.hidden && selected.textContent.endsWith("· "+row.pageId) &&
      selected.querySelector("strong")?.textContent;
  }
  const formatNames={standard:"Standard",premium:"Premium"};
  function prepare(row,action,format=row.record?.format) {
    const {data,record}=row;
    feedbackItem=data.id;
    const page=verifiedPage(record);
    if (!page || busy) {
      notice.textContent="Verify the saved Facebook Page above, then try again.";
      return;
    }
    const version=revision, business=picker.value, owner=currentUser.id;
    const valid=()=>revision===version && business===picker.value && !signedOut &&
      currentUser?.id===owner && currentBusiness?.id===business;
    const checking=action==="checkRemoval";
    const remove=action==="remove", selecting=action==="setFormat";
    const confirm=byId("fpApprove");
    const run=async()=>{
      if (!valid() || busy || !verifiedPage(record)) return;
      busy=true;
      if (confirmBox.open) confirmBox.close();
      notice.textContent=checking ? "Checking the saved post and Page access…" : selecting ? "Saving advertisement format…" : action==="verifyPost" ? "Checking Facebook…" :
        remove ? "Removing the Facebook post…" : "Publishing and verifying the Facebook post…";
      render();
      let message, result;
      try {
        const extra={itemId:data.id,pageId:record.pageId,version:record.version,format};
        if (action==="publish") {
          const bytes=new TextEncoder().encode(JSON.stringify(
            [format,data.shopPath+(format==="standard" ? "?format=standard" : ""),data.name,data.price,data.description,data.media.url]));
          const hash=await crypto.subtle.digest("SHA-256",bytes);
          extra.digest=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
        }
        result=await manual(action,extra,valid);
        if (result.itemId!==data.id || result.pageId!==record.pageId || !result.version ||
            typeof result.published!=="boolean") throw Error("refresh_required");
        if ((selecting || action==="publish") && result.format!==format) throw Error("refresh_required");
        if (checking && (result.removal!=="checked" || result.version!==record.version ||
            result.format!==format || !result.published || result.phase!=="published")) throw Error("refresh_required");
        message=checking ? "The saved post, format, version and Page access match. Nothing was removed." : selecting ? formatNames[format]+" selected for "+data.name+"." : result.removal==="unconfirmed" ? "Removal remains unconfirmed. Check the Facebook post and Page permissions. Publishing and removal stay locked." :
          result.phase==="published" ? data.name+" published and verified on "+page+"." :
          result.phase==="unpublished" ? "Removal verified. "+data.name+" remains in your StoreNest catalogue." :
          "Waiting for Facebook verification. Use Verify status to check again.";
      } catch (error) {
        result=null;
        message=errors[error.message] || (checking ? "Could not complete the check. Nothing was removed." : "Outcome unconfirmed. Check Facebook and refresh products. Do not repeat the action.");
      } finally {
        if (valid() && checking) {
          busy=false;
          notice.textContent=message;
          render();
        } else if (valid() && result) {
          row.record=result;
          row.publication=result.published ? result : null;
          busy=false;
          notice.textContent=message;
          render();
        } else if (valid()) {
          await load(message,remove ? data.id : null);
        }
      }
    };
    if (checking || selecting || action==="verifyPost") return run();
    byId("fpQuestion").textContent=remove ? "Remove Facebook post?" : "Publish to Facebook?";
    byId("fpDecision").textContent=remove ?
      "Remove the post for "+data.name+" from "+page+"? The StoreNest listing will stay in your catalogue." :
      "Publish "+data.name+" · "+data.price+" to "+page+" using "+formatNames[format]+"? "+
      (format==="standard" ? "Original photo and description linked to the storefront." :
        "Branded shopping link with the green Shop on StoreNest design. Facebook controls the final preview.");
    confirm.textContent=remove?"Remove post":"Publish now";
    confirm.dataset.kind=action;
    confirm.onclick=run;
    confirmBox.showModal();
  }

  let request, lastAd, imageUrl;
  function releasePreview() {
    request?.abort();
    request=null;
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl=null;
    post.replaceChildren();
  }
  dialog.addEventListener("close",()=>{ if (!dialog.open) releasePreview(); });

  function clear() {
    busy=unavailable=false;
    notice.textContent="";
    if (confirmBox.open) confirmBox.close();
    revision++;
    if (dialog.open) dialog.close();
    releasePreview();
    lastAd=null;
    list.replaceChildren();
    products = [];
    store = null;
    state.textContent = "";
    for (const key of ["Total","Published","Unpublished"]) byId("fp"+key).textContent = "—";
    for (const button of filters) button.disabled = true;
  }

  function listingPrice(item) {
    const money=value=>"R"+Number(value).toFixed(2);
    if (item.item_type!=="service") return money(item.price);
    const {price_range_min:min,price_range_max:max}=item;
    if (min!=null && max!=null && Number(min)!==Number(max)) return money(min)+" – "+money(max);
    const value=min ?? max ?? (Number(item.price)>0 ? item.price : null);
    return value==null ? "Request a quote" : money(value);
  }

  function content(item,record) {
    const media = catalogMediaEntries(item).find(entry=>!isProductVideo(entry.url) &&
      (!record || !/\.mov([?#]|$)/i.test(entry.url))) ||
      (!isProductVideo(item.image_url) && normalizeCatalogMedia(item.image_url));
    const price = record && typeof item.price==="number" ? listingPrice(item) : ownerItemPriceLabel(item);
    const url = new URL("/storefront.html",location.origin);
    url.searchParams.set("slug",store.slug);
    const visible = store.is_published && store.slug && item.is_available;
    const productLink = visible ? url.href+"&item="+encodeURIComponent(item.id) : null;
    url.searchParams.set("adItem",item.id);
    const link = visible ? url.href : null;
    const description = item.description?.trim() || "";
    const shopPath = "/shop/"+store.slug+"/"+item.id;
    return {id:item.id,name:item.name,price,media,description,link,productLink,shopPath};
  }

  function photo(parent, data) {
    const fallback = make("span","Image unavailable","fp-image");
    if (!data.media) return parent.append(fallback);
    const image = make("img",null,"fp-image");
    image.alt = data.name;
    image.loading = "lazy";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("error",()=>image.replaceWith(fallback),{once:true});
    parent.append(image);
    if (isPrivateR2Uri(data.media.url)) {
      loadPrivateR2Image(image,data.media,store.id,currentUser.id).then(()=>{
        if (!image.hasAttribute("src")) image.replaceWith(fallback);
      });
    } else image.src = data.media.url;
  }

  function purchase(data, label) {
    if (!data.link) return make("small","Purchase link unavailable until the product and store are public.");
    const anchor = make("a",label || data.link);
    anchor.href = data.link;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    return anchor;
  }

  async function preview(data,format) {
    releasePreview();
    const business=store.id, owner=currentUser.id, version=revision;
    const controller=request=new AbortController();
    const valid=()=>dialog.open && request===controller && revision===version && !signedOut &&
      owner===currentUser?.id && business===picker.value && currentBusiness?.id===business;
    // The connection panel clears this identity on every business or session change.
    const selected = byId("fbSelected");
    const page = selected.hidden ? null : selected.querySelector("strong")?.textContent;
    const picture = page && selected.querySelector("img");
    const header = make("div",null,"fp-account");
    const avatar = picture ? picture.cloneNode() : make("span",page ? page.slice(0,2).toUpperCase() : "—");
    avatar.className = "fp-avatar";
    header.append(avatar,make("strong",page || "No verified Page selected"));
    const status=make("p","Preparing advertisement…");
    status.setAttribute("role","status");
    post.append(header,status);
    byId("fpPreviewTitle").textContent=formatNames[format]+" preview";
    dialog.querySelector("p").textContent=format==="standard" ?
      "Original photo linked to the storefront. Facebook controls the final appearance and crop." :
      "Branded shopping link. Facebook controls the final appearance and crop.";
    dialog.showModal();
    dialog.scrollTop=0;
    if (!data.link || !data.media || isPrivateR2Uri(data.media.url)) {
      status.textContent="An advertisement needs a public store, available listing and public photo.";
      photo(post,data);
      return;
    }
    if (format==="standard") {
      status.textContent=[data.name+" · "+data.price,data.description].filter(Boolean).join("\n\n");
      const link=purchase(data);
      link.replaceChildren();
      photo(link,data);
      post.append(link);
      return;
    }
    const path="/advert/"+encodeURIComponent(store.slug)+"/"+encodeURIComponent(data.id)+
      "/preview?business="+encodeURIComponent(business);
    const previous=lastAd?.path===path ? lastAd : null;
    try {
      const response=await fetch(path,{signal:controller.signal,cache:"no-store",redirect:"error",
        credentials:"omit",headers:previous?.tag ? {"If-None-Match":previous.tag} : {}});
      if (!valid()) return;
      const tag=response.headers.get("ETag");
      const reuse=response.status===304 && previous?.tag && previous.tag===tag;
      if (!reuse && (response.status!==200 || response.headers.get("Content-Type")!=="image/jpeg"))
        throw Error();
      const blob=reuse ? previous.blob : await response.blob();
      if (!valid()) return;
      const image=make("img",null,"fp-ad");
      image.alt=[data.name,data.price,data.description,"Shop on StoreNest"].filter(Boolean).join(" · ");
      image.src=imageUrl=URL.createObjectURL(blob);
      await image.decode();
      if (!valid()) return;
      if (image.naturalWidth!==1200 || image.naturalHeight!==1200) throw Error();
      lastAd={path,tag,blob};
      const link=purchase(data);
      link.replaceChildren(image);
      status.replaceWith(link);
    } catch {
      if (!valid()) return;
      lastAd=null;
      status.textContent="Advertisement unavailable. Close and reopen Preview to try again.";
      photo(post,data);
      post.append(purchase(data,"Visit storefront ↗"));
    }
  }

  function render() {
    list.replaceChildren();
    const published = products.filter(row=>row.publication);
    byId("fpTotal").textContent = products.length;
    byId("fpPublished").textContent = published.length;
    byId("fpUnpublished").textContent = products.length-published.length;
    for (const button of filters) {
      button.disabled = false;
      button.setAttribute("aria-pressed",String(button.dataset.filter===filter));
    }
    const visible = products.filter(row=>filter==="all" || Boolean(row.publication)===(filter==="published"));
    state.textContent = !products.length ? "This business has no products or services yet." :
      !visible.length ? "No "+filter+" listings." : "";
    if (unavailable) {
      byId("fpPublished").textContent=byId("fpUnpublished").textContent="—";
      for (const button of filters) button.disabled=true;
      state.textContent="Facebook status unavailable. Refresh listings before posting.";
    }
    for (const row of visible) {
      const {data,publication,record}=row;
      const pending=record && !["unpublished","published"].includes(record.phase);
      const verify=["checking","deleted","removing"].includes(record?.phase);
      const card = make("article");
      const summary = make("div",null,"fp-summary");
      const details = make("div");
      const buttons = make("div",null,"fp-buttons");
      list.append(card);
      card.append(summary,buttons);
      photo(summary,data);
      summary.append(details);
      details.append(make("h5",data.name),make("strong",data.price),make("br"),
        make("span",unavailable ? "Unverified" : ["deleted","removing"].includes(record?.phase) ? "Removal pending verification" : pending ? (verify ? "Verification pending" : "Outcome unconfirmed") :
          publication ? "Published" : "Not published","fp-label"),
        make("p",data.description || "No description provided."),purchase({link:data.productLink},"View listing on StoreNest ↗"));
      const compatible=record && ["standard","premium"].includes(record.format);
      const format=compatible ? record.format : "premium";
      if (record && !compatible) {
        details.append(make("small",errors.publisher_update_required));
      } else if (record) {
        const label=make("label","Advertisement format","fp-format");
        const select=make("select");
        select.setAttribute("aria-label","Advertisement format for "+data.name);
        select.append(new Option("Standard","standard"),new Option("Premium","premium"));
        select.value=format;
        select.disabled=busy || pending || Boolean(publication) || !record.format;
        select.onchange=()=>{
          const next=select.value;
          select.value=format;
          if (next!==format && !select.disabled) prepare(row,"setFormat",next);
        };
        label.append(select,make("span",format==="standard" ?
          "Original photo and caption" : "Branded Shop on StoreNest image"));
        details.append(label);
        if (publication) details.append(make("small","Remove this post before changing its format."));
      }
      const show = make("button","Preview");
      show.disabled=busy || Boolean(record && !compatible);
      show.type = "button";
      show.onclick = ()=>preview(data,format);
      const action = make("button",publication ? "Remove from Facebook" : "Publish to Facebook");
      action.type = "button";
      const operation=verify ? "verifyPost" : publication ? "remove" : "publish";
      action.dataset.kind=operation;
      if (verify) action.textContent="Verify status";
      else if (pending) action.textContent="Action locked";
      action.disabled = busy || !record || !compatible || (pending && !verify) || (!publication && !verify && (!data.link || !data.media));
      action.onclick=()=>prepare(row,operation);
      if (pending && !verify) details.append(make("small","Refresh listings and check the Page. Do not repeat this action."));
      action.setAttribute("aria-describedby","fpNote");
      action.title = byId("fpNote").textContent;
      buttons.append(show);
      if (compatible && record.phase==="published") {
        const check=make("button","Check removal");
        check.type="button";
        check.disabled=busy;
        check.onclick=()=>prepare(row,"checkRemoval");
        buttons.append(check);
      }
      buttons.append(action);
      if (record && data.id===feedbackItem && notice.textContent) {
        const feedback=make("small",notice.textContent,"fp-feedback");
        buttons.append(feedback);
      }
      if (publication?.url && /^https:\/\/www\.facebook\.com\//.test(publication.url))
        buttons.append(purchase({link:publication.url},"View Facebook post ↗"));
    }
  }

  async function load(message="",failedItem=null) {
    clear();
    feedbackItem=failedItem;
    if (panel.hidden || signedOut) return;
    const id = picker.value;
    const owner = currentUser?.id;
    if (!id || !owner || !client || currentBusiness?.id!==id) {
      state.textContent = "Select a business to view its listings.";
      return;
    }
    const version = revision;
    const valid = ()=>revision===version && id===picker.value && owner===currentUser?.id && currentBusiness?.id===id;
    if (generation!==id) filter = "all";
    generation = id;
    state.textContent = "Loading listings…";
    try {
      const result = await client.from("businesses").select("id,slug,is_published")
        .eq("id",id).eq("owner_id",owner).single();
      if (!valid()) return;
      if (result.error || result.data?.id!==id) throw Error();
      const rows = new Map();
      for (let offset=0;;) {
        const {data,error} = await client.from("business_items")
          .select("id,business_id,item_type,name,description,price,price_range_min,price_range_max,image_url,media_urls,fashion_color_sets,customization_options,is_available")
          .eq("business_id",id).in("item_type",["product","service"])
          .order("display_order").order("created_at",{ascending:false}).order("id").range(offset,offset+99);
        if (!valid()) return;
        if (error || !Array.isArray(data)) throw Error();
        for (const row of data) {
          if (row.business_id!==id || !["product","service"].includes(row.item_type) || !row.id) throw Error();
          rows.set(row.id,row);
        }
        if (data.length<100) break;
        offset+=data.length;
      }
      store=result.data;
      const records=new Map();
      let confirmed=0, unconfirmed=0;
      try {
        const status=await manual("publications",{catalogue:true},valid);
        if (status.eligible!==false && !Array.isArray(status.records)) throw Error();
        for (const record of status.records || []) {
          if (!record.version || !record.pageId || records.has(record.itemId) ||
              typeof record.published!=="boolean") throw Error();
          if (rows.has(record.itemId)) records.set(record.itemId,record);
        }
        // Reconcile existing posts independently. Never publish or DELETE from a list request.
        if (typeof message!=="string" || !message) {
          for (const [itemId,record] of records) {
            if (!valid()) return;
            if (!record.published) continue;
            try {
              const next=await manual("publications",{itemId,pageId:record.pageId,reconcile:true},valid);
              if (next.itemId!==itemId || next.pageId!==record.pageId || !next.version ||
                  typeof next.published!=="boolean") throw Error();
              records.set(itemId,next);
              if (next.removal==="confirmed") confirmed++;
              if (next.removal==="unconfirmed") unconfirmed++;
            } catch { unconfirmed++; }
          }
        }
      } catch {
        if (!valid()) return;
        records.clear();
        unavailable=true;
        filter="all";
      }
      if (!valid()) return;
      products=Array.from(rows.values(),item=>{
        const record=records.get(item.id) || null;
        return {data:content(item,record),record,publication:record?.published ? record : null};
      });
      if (typeof message==="string" && message) notice.textContent=message;
      else if (unconfirmed) notice.textContent="Some posts could not be verified. Their last saved status is shown.";
      else if (confirmed) notice.textContent="Facebook removal verified. The affected products can be published again.";
      render();
      // A failed Remove reloads the catalogue. Bring the outcome back into
      // view even when the active filter hides the refreshed card.
      if (failedItem && notice.textContent) notice.scrollIntoView({block:"center"});
    } catch {
      if (valid()) {
        clear();
        if (failedItem) notice.textContent=message;
        state.textContent="Could not load listings. Check your connection and choose Refresh listings.";
      }
    }
  }
  function bind(instance) {
    if (!instance || instance===client) return;
    subscription?.unsubscribe();
    client=instance;
    subscription=client.auth.onAuthStateChange(event=>{
      if (event==="SIGNED_OUT") {
        signedOut=true;
        generation=null;
        clear();
      } else if (event==="SIGNED_IN") {
        signedOut=false;
        setTimeout(load,0);
      }
    }).data.subscription;
    load();
  }
  for (const button of filters) button.onclick=()=>{filter=button.dataset.filter;render();};
  byId("fpCancel").onclick=()=>confirmBox.close();
  byId("fpClose").onclick=()=>dialog.close();
  byId("fpRefresh").onclick=load;
  picker.addEventListener("change",load);
  window.addEventListener("storenest:business-client-ready",e=>bind(e.detail.client));
  for (const event of ["storenest:business-selection-ready","storenest:catalogue-updated","storenest:facebook-refresh"])
    window.addEventListener(event,load);
  window.addEventListener("pageshow",e=>{if(e.persisted)load();});
  document.addEventListener("visibilitychange",()=>{if(!document.hidden && !dialog.open && !confirmBox.open && !busy && !panel.hidden)load();});
  bind(window.StoreNestBusinessClient);
})();
