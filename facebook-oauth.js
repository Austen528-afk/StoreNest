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

  let client, subscription, revision = 0, signedOut = false;
  const url = new URL(location.href);
  let failure = url.searchParams.get("fb_error");
  if (failure) {
    url.searchParams.delete("fb_error");
    history.replaceState(history.state,"",url);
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
    view.clear();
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
      const post = async (action,pageId) => {
        const start = action==="start";
        const response = await fetch(start ? "/api/facebook/oauth/start" : "/api/facebook/pages",{
          method:"POST",cache:"no-store",redirect:"error",
          headers:{"Content-Type":"application/json",Authorization:"Bearer "+session.access_token},
          body:JSON.stringify(start ? {businessId:id} : {action,businessId:id,pageId})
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
      let returning = false;
      try {
        const pending = JSON.parse(sessionStorage.getItem("snFacebookReturn"));
        returning = pending?.owner===session.user.id && pending.business===id && Date.now()-pending.time<900000;
        if (returning) sessionStorage.removeItem("snFacebookReturn");
      } catch {}
      if (failure==="persistence") warn("Connection save failed. Refresh to check the saved record before retrying.");
      else if (failure) warn("Authorization failed or was cancelled. Check Facebook access and try again.");
      else if (returning && !saved.is_authorized) warn("No saved connection was found after login. Please try again.");
      failure = null;

      async function allowLogin(reconnect) {
        connect.hidden = false;
        connect.textContent = reconnect ? "Reconnect Facebook" : "Connect Facebook";
        if (location.origin!=="https://storenest-eight.vercel.app") {
          note.textContent += " Login requires the configured StoreNest domain.";
          return;
        }
        const available = await fetch("/api/facebook/oauth/start",{cache:"no-store"})
          .then(r=>r.ok ? r.json() : null).catch(()=>null);
        if (!active()) return;
        if (!available?.available) {
          note.textContent += " Facebook login is currently unavailable.";
          return;
        }
        connect.disabled = false;
        connect.onclick = async () => {
          if (connect.disabled || !active() || (reconnect && !confirm("Reconnect Facebook? You will need to select your Page again."))) return;
          connect.disabled = disconnect.disabled = refresh.disabled = true;
          warn("");
          view.clear();
          status("Connecting","Opening Facebook to request authorization…");
          try {
            const result = await post("start");
            if (!active()) return;
            if (new URL(result.authorization_url).origin!=="https://www.facebook.com") throw Error();
            try {
              sessionStorage.setItem("snFacebookReturn",JSON.stringify({owner:session.user.id,business:id,time:Date.now()}));
            } catch {}
            location.assign(result.authorization_url);
          } catch {
            if (active()) {
              status("Authorization failed","Could not start Facebook login. Refresh status and retry.","warn");
              refresh.disabled = false;
            }
          }
        };
      }
      if (!saved.is_authorized) {
        status("Not connected",notice || "Connect your Facebook account to choose a Page for this business.");
        return allowLogin(false);
      }
      const stamp = saved.authorized_at ? " · " + new Date(saved.authorized_at).toLocaleString() : "";
      status("Connection saved","Authorization successful. Verifying Facebook access…" + stamp);
      disconnect.hidden = false;
      disconnect.onclick = async () => {
        if (!active() || !confirm("Disconnect Facebook from " + el("fbBusiness").textContent +
          "? The saved Page and token for this business will be removed. Other businesses stay connected.")) return;
        const change = ++revision;
        view.clear();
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
