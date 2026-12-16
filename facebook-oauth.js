(() => {
  "use strict";
  const el = id => document.getElementById(id);
  const business = el("businessSelect");
  const view = window.StoreNestFacebookPages;
  const connect = el("facebookConnectButton");
  const disconnect = el("fbDisconnect");
  const refresh = el("facebookRefresh");
  const account = el("fbAccount");
  const badge = el("fbStatus");
  const note = el("facebookOAuthMessage");
  const alert = el("fbAlert");
  const panel = el("socialMediaPlatformsDashboard");
  if (!view || !panel || !business) return;

  // The owner directory is separate from the business Page picker and product controls.
  const directory = document.createElement("article");
  directory.className = "panel settings-panel";
  directory.hidden = true;
  directory.style.overflowWrap = "anywhere";

  const heading = document.createElement("h4");
  heading.textContent = "Your Facebook accounts";
  const hint = document.createElement("p");
  hint.textContent = "These accounts belong to your StoreNest login. Adding one won’t change a store’s Page or publish anything. Switch profiles on Facebook first if it signs you in automatically.";
  const accounts = document.createElement("div");
  accounts.setAttribute("aria-live","polite");
  const add = document.createElement("button");
  add.type = "button";
  add.className = "button button-secondary";
  add.textContent = "Connect another Facebook account";
  directory.append(heading,hint,accounts,add);
  el("fbCard").after(directory);

  async function showAccounts(post,active,allowLogin) {
    directory.hidden = false;
    accounts.textContent = "Checking accounts…";
    try {
      const {accounts:ids} = await post("accounts");
      if (!active()) return;
      accounts.textContent = ids.length ? "" : "No saved accounts.";
      void allowLogin(false,add);
      for (const id of ids) {
        const section = document.createElement("details");
        const title = document.createElement("summary");
        title.style.cursor = "pointer";
        section.style.marginBlock = "12px";
        title.textContent = "Facebook account …"+id.slice(-4);
        const list = document.createElement("ul");
        section.append(title,list);
        accounts.append(section);
        try {
          const result = await post("accountPages",id);
          if (!active()) return;
          title.textContent = result.name+" · "+result.pages.length+(result.pages.length===1 ? " authorised Page" : " authorised Pages");
          for (const page of result.pages) {
            const item = document.createElement("li");
            item.textContent = page.name+" · ID "+page.id;
            list.append(item);
          }
        } catch (error) {
          if (!active()) return;
          title.textContent += error.message==="authorization_expired"
            ? " · Access expired or revoked" : " · Pages unavailable. Refresh status to retry.";
        }
      }
    } catch {
      if (active()) accounts.textContent="Accounts unavailable. Refresh status to retry.";
    }
  }

  let client, subscription, revision = 0, signedOut = false;
  const url = new URL(location.href);
  let failure = url.searchParams.get("fb_error");
  if (failure) {
    url.searchParams.delete("fb_error");
    history.replaceState(history.state,"",url);
  }

  const check = el("fbCheck"), request = el("fbRequest");
  const message = el("fbCheckMessage"), checks = el("fbChecks");
  const labels = {
    pages_show_list:"pages_show_list",pages_manage_posts:"pages_manage_posts",
    pages_read_engagement:"pages_read_engagement",account:"Account authorization",
    page:"Selected Page access",pageToken:"Page authorization",task:"Create content task",read:"Read Page posts"
  };
  function clearChecks() {
    checks.replaceChildren();
    check.disabled = request.hidden = true;
    check.onclick = request.onclick = null;
    message.textContent = "Connect Facebook to check permissions.";
  }
  function renderChecks(result) {
    const statuses = {granted:"Granted",missing:"Missing",expired:"Expired",invalid:"Invalid or revoked",
      valid:"Valid",not_selected:"No Page selected",verified:"Verified"};
    let needsLogin = false;
    for (const [key,title] of Object.entries(labels)) {
      const value = key.startsWith("pages_") ? result.permissions?.[key] : result[key];
      const row = document.createElement("div"), term = document.createElement("dt"), state = document.createElement("dd");
      term.textContent = title;
      state.textContent = Object.hasOwn(statuses,value) ? statuses[value] : "Unverified";
      if (["valid","verified","granted"].includes(value)) state.dataset.kind="ok";
      if (["expired","invalid","missing"].includes(value)) {
        state.dataset.kind="warn";
        if (key!=="task") needsLogin=true;
      }
      const expiry = key==="account" ? result.accountExpires : key==="pageToken" ? result.pageExpires : null;
      if (expiry>0) state.textContent+=" · "+new Date(expiry*1000).toLocaleString();
      if (expiry===0 && value==="valid") state.textContent+=" · No scheduled expiry";
      row.append(term,state);
      checks.append(row);
    }
    request.hidden = !needsLogin;
    message.textContent = result.ready===true ? "Publishing and removal prerequisites met. Reading Page posts verified. No write actions tested."
      : result.page==="not_selected" ? "Select a Page, then check again."
      : result.task==="missing" ? "Ask a Page administrator for permission to create content, then check again."
      : needsLogin ? "Review Facebook access for the saved Page. After reauthorization, check again."
      : "Some checks are unverified. Try again before relying on these results.";
  }
  function bindChecks(post,active,login) {
    message.textContent = "Check access for this business and its saved Page.";
    check.disabled=false;
    request.onclick=()=>login(true,request);
    check.onclick=async()=>{
      if (!active() || check.disabled) return;
      const run=check.onclick;
      check.disabled=request.hidden=true;
      checks.replaceChildren();
      message.textContent="Checking with Facebook…";
      try {
        const result=await post("permissions");
        if (active() && check.onclick===run) renderChecks(result);
      } catch {
        if (active() && check.onclick===run) renderChecks({});
      } finally {
        if (active() && check.onclick===run) check.disabled=false;
      }
    };
  }

  function status(label, text, tone="") {
    badge.textContent = label;
    badge.dataset.tone = tone;
    note.textContent = text;
  }
  function warn(text) {
    alert.hidden = !text;
    alert.textContent = text;
  }
  function reset() {
    revision++;
    directory.hidden = add.disabled = true;
    add.onclick = null;
    accounts.replaceChildren();
    view.clear();
    clearChecks();
    warn("");
    account.replaceChildren();
    account.hidden = disconnect.hidden = connect.hidden = true;
    disconnect.disabled = refresh.disabled = false;
    connect.disabled = true;
    el("fbBusiness").textContent = signedOut ? "" : business.selectedOptions[0]?.textContent || "";
    status("Checking","Checking saved authorization…");
  }

  // Capture the business and session for this render. Ignore all obsolete responses.
  async function load(notice="") {
    reset();
    if (panel.hidden) return;
    const id = business.value;
    const version = revision;
    const active = () => version===revision && business.value===id && !signedOut;
    if (!client || !id || signedOut) return status("Not connected","Sign in and choose a business.");
    const row = result => Array.isArray(result.data) ? result.data[0] : result.data;
    try {
      const {data:{session}} = await client.auth.getSession();
      if (!active()) return;
      if (!session?.access_token) throw Error();
      const post = async (action,pageId,reauthorize=false,addAccount=false) => {
        const start = action==="start";
        const response = await fetch(start ? "/api/facebook/oauth/start" : "/api/facebook/pages",{
          method:"POST",cache:"no-store",redirect:"error",
          headers:{"Content-Type":"application/json",Authorization:"Bearer "+session.access_token},
          body:JSON.stringify(start ? {businessId:id,reauthorize,addAccount}
            : action==="accountPages" ? {action,businessId:id,accountId:pageId} : {action,businessId:id,pageId})
        });
        const result = await response.json();
        if (!response.ok) throw Error(result.error || "unavailable");
        return result;
      };
      const [auth,selection] = await Promise.all([
        client.rpc("facebook_oauth_connection_status",{p_business_id:id}),
        client.rpc("facebook_page_selection_status",{p_business_id:id})
      ]);
      if (!active()) return;
      const saved = row(auth);
      if (auth.error || typeof saved?.is_authorized!=="boolean") throw Error();
      let returning = false, adding = false;
      try {
        const pending = JSON.parse(sessionStorage.getItem("snFacebookReturn"));
        returning = pending?.owner===session.user.id && pending.business===id && Date.now()-pending.time<900000;
        adding = returning && pending.addAccount===true;
        if (returning) sessionStorage.removeItem("snFacebookReturn");
      } catch {}
      if (failure==="duplicate") warn("That account is already connected. Switch to another Facebook profile and try again.");
      else if (failure==="page") warn("Authorization saved. Select your Facebook Page again.");
      else if (failure==="persistence") warn("Connection save failed. Refresh to check the saved record before retrying.");
      else if (failure) warn("Authorization failed or was cancelled. Check Facebook access and try again.");
      else if (returning && !saved.is_authorized && !adding) warn("No saved connection was found after login. Please try again.");
      failure = null;

      async function allowLogin(reconnect, target=connect) {
        if (!active()) return;
        if (target===connect) {
          connect.hidden = false;
          connect.textContent = reconnect ? "Reconnect Facebook" : "Connect Facebook";
        }
        // The compatibility build substitutes the configured host for the legacy origin.
        if (!["https://storenest-eight.vercel.app","https://www.storenest.co.za"].includes(location.origin)) {
          note.textContent = "Open the configured StoreNest domain to connect Facebook.";
          return;
        }
        const available = await fetch("/api/facebook/oauth/start",{cache:"no-store"})
          .then(r=>r.ok ? r.json() : null).catch(()=>null);
        if (!active()) return;
        if (!available?.available) {
          note.textContent += " Facebook login is currently unavailable.";
          return;
        }
        if (target===connect || target===add) target.disabled = false;
        const begin = async () => {
          if (target.disabled || !active() || (reconnect && !confirm("Review Facebook permissions? Include your saved Page to keep it connected."))) return;
          add.disabled = connect.disabled = disconnect.disabled = refresh.disabled = true;
          warn("");
          view.clear();
          clearChecks();
          status("Connecting","Opening Facebook to request authorization…");
          try {
            const result = await post("start",undefined,reconnect,target===add);
            if (!active()) return;
            if (new URL(result.authorization_url).origin!=="https://www.facebook.com") throw Error();
            try {
              sessionStorage.setItem("snFacebookReturn",JSON.stringify({owner:session.user.id,business:id,time:Date.now(),addAccount:target===add}));
            } catch {}
            location.assign(result.authorization_url);
          } catch {
            if (active()) {
              status("Authorization failed","Could not start Facebook login. Refresh status and retry.","warn");
              refresh.disabled = false;
            }
          }
        };
        if (target===connect || target===add) target.onclick=begin;
        else if (!target.hidden) await begin();
      }
      void showAccounts(post,active,allowLogin);
      if (!saved.is_authorized) {
        status("Not connected",notice || "Connect your Facebook account to choose a Page for this business.");
        return allowLogin(false);
      }
      bindChecks(post,active,allowLogin);
      const stamp = saved.authorized_at ? " · " + new Date(saved.authorized_at).toLocaleString() : "";
      status("Connection saved","Authorization successful. Verifying Facebook access…" + stamp);
      disconnect.hidden = false;
      disconnect.onclick = async () => {
        if (!active() || !confirm("Disconnect Facebook from " + el("fbBusiness").textContent +
          "? The saved Page and token for this business will be removed. Other businesses stay connected.")) return;
        const change = ++revision;
        directory.hidden = true;
  directory.style.overflowWrap = "anywhere";

        view.clear();
        clearChecks();
        disconnect.disabled = connect.disabled = refresh.disabled = true;
        status("Disconnecting","Removing this business’s connection…");
        try {
          if ((await post("disconnect")).disconnected!==true) throw Error();
          if (revision===change) load("Facebook disconnected for this business.");
        } catch {
          if (revision===change) {
            status("Disconnect unconfirmed","Refresh status before retrying.","warn");
            refresh.disabled = false;
          }
        }
      };

      const [profile,list] = await Promise.allSettled([post("profile"),post("list")]);
      if (!active()) return;
      const expired = [profile,list].some(r=>r.reason?.message==="authorization_expired");
      if (expired) {
        status("Access expired or revoked","The saved authorization no longer works. Reconnect to restore access.","warn");
        return allowLogin(true);
      }
      if (profile.value?.name) {
        view.person(account,profile.value,"Facebook account");
        status("Connected",(notice || "Connection saved") + " · Account verified" + stamp,"ok");
      } else {
        status("Verification unavailable","Connection saved. Could not verify the Facebook profile. Refresh or reconnect.","warn");
      }
      if (Array.isArray(list.value?.pages)) {
        view.show(list.value.pages,list.value.selectedPageId,async pageId=>{
          if (!active()) return;
          el("facebookPageOptions").disabled = el("facebookPageContinue").disabled = el("fbChange").disabled = true;
          refresh.disabled = disconnect.disabled = connect.disabled = true;
          clearChecks();
          el("facebookPageMessage").textContent = "Saving Page…";
          try {
            const result = await post("select",pageId);
            if (!active()) return;
            if (result.selectedPage?.id!==pageId) throw Error();
            load("Page saved");
          } catch {
            if (!active()) return;
            warn("Page save could not be verified. Refresh status before retrying.");
            refresh.disabled = false;
          }
        });
      } else {
        el("fbPages").hidden = false;
        const previous = row(selection);
        if (!selection.error && previous?.selected_page_name)
          view.person(el("fbSelected"),{name:previous.selected_page_name},"Saved Page · Access unverified · ID " + previous.selected_page_id);
        el("facebookPageMessage").textContent = "Pages unavailable. Check Page permissions, then refresh or reconnect.";
      }
      if (!profile.value?.name || !list.value?.pages?.length) await allowLogin(true);
    } catch {
      if (active()) status("Status unavailable","Could not read your saved connection. Sign in again or refresh status.","warn");
    }
  }

  function bind(instance) {
    if (!instance || instance===client) return;
    subscription?.unsubscribe();
    client = instance;
    subscription = client.auth.onAuthStateChange((event,session)=>{
      if (event==="SIGNED_OUT") {
        signedOut = true;
        reset();
        status("Signed out","Sign in to check your connection.");
      } else if (event==="SIGNED_IN" && session) {
        signedOut = false;
        setTimeout(()=>load(),0);
      }
    }).data.subscription;
    load();
  }
  window.addEventListener("storenest:business-client-ready",e=>bind(e.detail.client));
  for (const event of ["storenest:business-selection-ready","storenest:facebook-refresh"])
    window.addEventListener(event,()=>load());
  business.addEventListener("change",()=>load());
  refresh.onclick = ()=>load();
  window.addEventListener("pageshow",e=>{ if(e.persisted) load(); });
  bind(window.StoreNestBusinessClient);
})();
