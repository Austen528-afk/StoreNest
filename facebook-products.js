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

  function clear() {
    revision++;
    if (dialog.open) dialog.close();
    post.replaceChildren();
    list.replaceChildren();
    products = [];
    store = null;
    state.textContent = "";
    for (const key of ["Total","Published","Unpublished"]) byId("fp"+key).textContent = "—";
    for (const button of filters) button.disabled = true;
  }

  function content(item) {
    const media = catalogMediaEntries(item).find(entry=>!isProductVideo(entry.url)) ||
      (!isProductVideo(item.image_url) && normalizeCatalogMedia(item.image_url));
    const price = ownerItemPriceLabel(item);
    const url = new URL("/storefront.html",location.origin);
    url.searchParams.set("slug",store.slug);
    url.searchParams.set("item",item.id);
    const link = store.is_published && store.slug && item.is_available ? url.href : null;
    const description = item.description?.trim() || "";
    const caption = [item.name+" · "+price, description, link].filter(Boolean).join("\n\n");
    return {name:item.name, price, media, description, link, caption};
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

  function preview(data) {
    post.replaceChildren();
    // The connection panel clears this identity on every business or session change.
    const selected = byId("fbSelected");
    const page = selected.hidden ? null : selected.querySelector("strong")?.textContent;
    const picture = page && selected.querySelector("img");
    const header = make("div",null,"fp-account");
    const avatar = picture ? picture.cloneNode() : make("span",page ? page.slice(0,2).toUpperCase() : "—");
    avatar.className = "fp-avatar";
    header.append(avatar,make("strong",page || "No verified Page selected"));
    const body = data.link ? data.caption.slice(0,-data.link.length).trimEnd() : data.caption;
    post.append(header,make("p",body),purchase(data));
    dialog.showModal();
    dialog.scrollTop = 0;
    photo(post,data);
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
    state.textContent = !products.length ? "This business has no products yet." :
      !visible.length ? "No "+filter+" products." : "";
    for (const {data,publication} of visible) {
      const card = make("article");
      const summary = make("div",null,"fp-summary");
      const details = make("div");
      const buttons = make("div",null,"fp-buttons");
      list.append(card);
      card.append(summary,buttons);
      photo(summary,data);
      summary.append(details);
      details.append(make("h5",data.name),make("strong",data.price),make("br"),
        make("span",publication ? "Published" : "Not published","fp-label"),
        make("p",data.description || "No description provided."),purchase(data,"View product on StoreNest ↗"));
      const show = make("button","Preview");
      show.type = "button";
      show.onclick = ()=>preview(data);
      const action = make("button",publication ? "Remove from Facebook" : "Publish to Facebook");
      action.type = "button";
      action.disabled = true;
      action.setAttribute("aria-describedby","fpNote");
      action.title = byId("fpNote").textContent;
      buttons.append(show,action);
      if (publication?.url && /^https:\/\/www\.facebook\.com\//.test(publication.url))
        buttons.append(purchase({link:publication.url},"View Facebook post ↗"));
    }
  }

  async function load() {
    clear();
    if (panel.hidden || signedOut) return;
    const id = picker.value;
    const owner = currentUser?.id;
    if (!id || !owner || !client || currentBusiness?.id!==id) {
      state.textContent = "Select a business to view its products.";
      return;
    }
    const version = revision;
    const valid = ()=>revision===version && id===picker.value && owner===currentUser?.id && currentBusiness?.id===id;
    if (generation!==id) filter = "all";
    generation = id;
    state.textContent = "Loading products…";
    try {
      const result = await client.from("businesses").select("id,slug,is_published")
        .eq("id",id).eq("owner_id",owner).single();
      if (!valid()) return;
      if (result.error || result.data?.id!==id) throw Error();
      const rows = new Map();
      for (let offset=0;;) {
        const {data,error} = await client.from("business_items")
          .select("id,business_id,item_type,name,description,price,price_range_min,price_range_max,image_url,media_urls,fashion_color_sets,customization_options,is_available")
          .eq("business_id",id).eq("item_type","product")
          .order("display_order").order("created_at",{ascending:false}).order("id").range(offset,offset+99);
        if (!valid()) return;
        if (error || !Array.isArray(data)) throw Error();
        for (const row of data) {
          if (row.business_id!==id || row.item_type!=="product" || !row.id) throw Error();
          rows.set(row.id,row);
        }
        if (data.length<100) break;
        offset+=data.length;
      }
      store=result.data;
      // Step 6.2 has no verified publication ledger. Never infer publication from
      // catalogue availability, Page selection, UI events or local storage.
      products=Array.from(rows.values(),item=>({data:content(item),publication:null}));
      render();
    } catch {
      if (valid()) {
        clear();
        state.textContent="Could not load products. Check your connection and choose Refresh products.";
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
  byId("fpClose").onclick=()=>dialog.close();
  byId("fpRefresh").onclick=load;
  picker.addEventListener("change",load);
  window.addEventListener("storenest:business-client-ready",e=>bind(e.detail.client));
  for (const event of ["storenest:business-selection-ready","storenest:catalogue-updated","storenest:facebook-refresh"])
    window.addEventListener(event,load);
  window.addEventListener("pageshow",e=>{if(e.persisted)load();});
  document.addEventListener("visibilitychange",()=>{if(!document.hidden && !dialog.open && !panel.hidden)load();});
  bind(window.StoreNestBusinessClient);
})();
