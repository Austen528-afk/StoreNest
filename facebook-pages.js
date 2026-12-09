(() => {
  "use strict";
  const business = document.getElementById("businessSelect");
  const panel = document.querySelector('[aria-labelledby="facebookPageSelectionHeading"]');
  const fieldset = document.getElementById("facebookPageOptions");
  const continueButton = document.getElementById("facebookPageContinue");
  const notice = panel?.querySelector(".social-demo-notice");
  const badge = panel?.querySelector(".social-preview-label");
  const message = document.getElementById("facebookPageMessage");
  if (!business || !panel || !fieldset || !continueButton || !notice || !badge || !message) return;

  const preview = Array.from(fieldset.childNodes, node => node.cloneNode(true));
  let client = window.StoreNestBusinessClient || null;
  let generation = 0;
  let pages = [];
  let selected = null;
  let loading = false;
  const say = text => { message.textContent = text; };
  function reset() {
    pages = [];
    selected = null;
    loading = false;
    continueButton.disabled = true;
    badge.textContent = "DEMO DATA";
    notice.textContent = "Example Pages only. Choose one to preview the selection; no Facebook Pages were loaded.";
    fieldset.replaceChildren(...preview.map(node => node.cloneNode(true)));
    say("Authorize Facebook to load your Pages.");
  }
  function renderLive() {
    fieldset.replaceChildren();
    const legend = document.createElement("legend");
    legend.className = "social-visually-hidden";
    legend.textContent = "Select an authorized Facebook Page";
    fieldset.append(legend);
    for (const page of pages) {
      const label = document.createElement("label");
      label.className = "social-page-option";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "facebookPageLive";
      input.value = page.id;
      input.checked = page.id === selected;
      input.addEventListener("change", () => {
        selected = page.id;
        continueButton.disabled = loading;
      });
      const avatar = document.createElement("span");
      avatar.className = "social-page-avatar";
      avatar.textContent = page.name.trim().slice(0, 2).toUpperCase();
      avatar.setAttribute("aria-hidden", "true");
      const info = document.createElement("span");
      info.className = "social-page-name";
      const title = document.createElement("strong");
      title.textContent = page.name;
      const detail = document.createElement("small");
      detail.textContent = "Authorized Facebook Page";
      info.append(title,detail);
      label.append(input,avatar,info);
      fieldset.append(label);
    }
    badge.textContent = selected ? "PAGE SELECTED" : "LIVE PAGES";
    notice.textContent = pages.length
      ? "These are the actual Pages available to your authorized Facebook account."
      : "No Facebook Pages are available to select. Check the permissions on Facebook.";
    say(selected ? "Selected Page: " + (pages.find(p=>p.id===selected)?.name || "") :
      pages.length ? "Choose your business Page, then click Continue." :
      "No Pages returned. You may need to authorize Page access on Facebook.");
    continueButton.disabled = !selected || loading;
  }
  async function request(action, pageId, businessId) {
    const {data:{session}={},error} = await client.auth.getSession();
    if (error || !session?.access_token) throw Error("Sign in to StoreNest first.");
    const response = await fetch("/api/facebook/pages", {
      method:"POST",cache:"no-store",
      headers:{"Content-Type":"application/json","Authorization":"Bearer "+session.access_token},
      body:JSON.stringify({businessId,action,...(pageId ? {pageId} : {})})
    });
    const result = await response.json();
    if (!response.ok) {
      if (result.error === "facebook_authorization_required")
        throw Error("Connect your Facebook account first.");
      if (result.error === "facebook_pages_unavailable")
        throw Error("Facebook Pages could not be loaded. Review your Page permissions.");
      throw Error("Facebook Page selection is unavailable.");
    }
    return result;
  }
  async function refresh() {
    const epoch = ++generation;
    const businessId = business.value;
    reset();
    if (!businessId || !client) return;
    try {
      const {data,error} = await client.rpc("facebook_page_selection_status", {p_business_id:businessId});
      if (epoch !== generation || businessId !== business.value) return;
      if (error) {say("Page status could not be verified.");return;}
      const status = Array.isArray(data) ? data[0] : data;
      if (status?.is_authorized !== true) return;
      loading = true;
      say("Loading your authorized Facebook Pages…");
      const result = await request("list",null,businessId);
      if (epoch !== generation || businessId !== business.value) return;
      pages = Array.isArray(result.pages) ? result.pages.filter(p=>
        /^[0-9]{1,40}$/.test(p?.id||"") && typeof p?.name==="string" && p.name.length<=200) : [];
      selected = pages.some(p=>p.id===result.selectedPageId) ? result.selectedPageId : null;
      loading = false;
      renderLive();
    } catch (error) {
      if (epoch === generation) say(error?.message || "Facebook Pages could not be loaded.");
    } finally {
      if (epoch === generation) {
        loading = false;
        continueButton.disabled = !selected;
      }
    }
  }
  continueButton.addEventListener("click", async () => {
    if (!selected || loading || !client || !business.value) return;
    const epoch = generation;
    const businessId = business.value;
    const pageId = selected;
    loading = true;
    continueButton.disabled = true;
    say("Saving your Facebook Page…");
    try {
      const result = await request("select",pageId,businessId);
      if (epoch !== generation || businessId !== business.value) return;
      selected = result.selectedPage?.id === pageId ? pageId : null;
      renderLive();
      if (selected) say("Facebook Page saved for this business. Automatic posting is not enabled yet.");
    } catch (error) {
      if (epoch === generation) say(error?.message || "Unable to save Facebook Page.");
    } finally {
      if (epoch === generation) {
        loading = false;
        continueButton.disabled = !selected;
      }
    }
  });
  window.addEventListener("storenest:business-client-ready",event=>{
    client = event.detail?.client || window.StoreNestBusinessClient || null;
    refresh();
  });
  business.addEventListener("change",refresh);
  window.addEventListener("storenest:business-selection-ready",refresh);
  refresh();
})();
