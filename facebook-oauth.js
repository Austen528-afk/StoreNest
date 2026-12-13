(() => {
  "use strict";
  const button = document.getElementById("facebookConnectButton");
  const message = document.getElementById("facebookOAuthMessage");
  const businessSelector = document.getElementById("businessSelect");
  const previewLabel = document.querySelector('[aria-labelledby="facebookAuthorizationHeading"] .social-preview-label');
  if (!button || !message || !businessSelector) return;
  let client = window.StoreNestBusinessClient || null;
  const identity = document.getElementById("facebookIdentity");
  let epoch = 0;
  let pending = false;
  const say = text => { message.textContent = text; };
  function reset() {
    ++epoch;
    identity.hidden = true;
    identity.textContent = "";
    button.disabled = true;
    button.textContent = "Connect Facebook";
    previewLabel.textContent = "CHECKING";
    say("Checking saved authorization…");
  }
  async function refresh() {
    reset();
    const current = epoch;
    const businessId = businessSelector.value;
    if (!client || !businessId) return say("Sign in and select your business.");
    try {
      const {data,error} = await client.rpc("facebook_oauth_connection_status",{p_business_id:businessId});
      if (current !== epoch) return;
      const row = Array.isArray(data) ? data[0] : data;
      if (error || typeof row?.is_authorized !== "boolean") throw Error();
      if (!row.is_authorized) {
        previewLabel.textContent = "NOT CONNECTED";
        say("No Facebook authorization saved for this business.");
      } else {
        previewLabel.textContent = "SAVED";
        say("Authorization saved. Checking Facebook access…");
        try {
          const {data:{session}} = await client.auth.getSession();
          if (!session?.access_token || current !== epoch) throw Error();
          const response = await fetch("/api/facebook/pages",{
            method:"POST", cache:"no-store",
            headers:{"Content-Type":"application/json",Authorization:"Bearer "+session.access_token},
            body:JSON.stringify({businessId,action:"profile"})
          });
          const account = await response.json();
          if (current !== epoch) return;
          if (!response.ok || typeof account.name !== "string" || !account.name.trim()) throw Error();
          identity.textContent = account.name;
          identity.hidden = false;
          previewLabel.textContent = "CONNECTED";
          button.textContent = "Facebook connected";
          say("Account verified for " + businessSelector.selectedOptions[0].textContent +
            (row.authorized_at ? " · Authorized " + new Date(row.authorized_at).toLocaleString() : ""));
          return;
        } catch {
          if (current !== epoch) return;
          previewLabel.textContent = "CHECK ACCESS";
          say("Authorization saved, but Facebook access could not be verified. Refresh or reconnect. Reconnecting clears the saved Page.");
          button.textContent = "Reconnect Facebook";
        }
      }
      if (location.origin !== "https://storenest-eight.vercel.app") {
        say(message.textContent + " Start login on storenest-eight.vercel.app so the callback can verify this browser.");
        return;
      }
      const result = await fetch("/api/facebook/oauth/start",{cache:"no-store"}).catch(()=>null);
      const status = await result?.json().catch(()=>null);
      if (current !== epoch) return;
      button.disabled = pending || !result?.ok || status?.available !== true;
      if (button.disabled && !pending) say(message.textContent + " Facebook login is unavailable.");
    } catch {
      if (current !== epoch) return;
      previewLabel.textContent = "UNVERIFIED";
      say("Could not read the saved connection. Refresh status or sign in again.");
    }
  }
  function bind(instance) {
    client = instance;
    client?.auth.onAuthStateChange(event=>{
      if (event==="SIGNED_OUT") {
        reset();
        say("Sign in to check Facebook access.");
        window.dispatchEvent(new Event("storenest:facebook-clear"));
      } else if (event==="SIGNED_IN") {
        setTimeout(()=>window.dispatchEvent(new Event("storenest:facebook-refresh")),0);
      }
    });
    refresh();
  }
  window.addEventListener("storenest:business-client-ready",event=>bind(event.detail.client));
  businessSelector.addEventListener("change",refresh);
  window.addEventListener("storenest:business-selection-ready",refresh);
  window.addEventListener("storenest:facebook-refresh",refresh);
  document.getElementById("facebookRefresh").onclick = ()=>window.dispatchEvent(new Event("storenest:facebook-refresh"));
  window.addEventListener("pageshow",event=>{
    if (event.persisted) window.dispatchEvent(new Event("storenest:facebook-refresh"));
  });
  button.addEventListener("click", async () => {
    if (button.disabled || pending || !client || !businessSelector.value) return;
    const current = epoch;
    const businessId = businessSelector.value;
    pending = true;
    button.disabled = true;
    say("Opening Facebook authorization…");
    try {
      const {data:{session},error} = await client.auth.getSession();
      if (error || !session?.access_token) throw new Error("Sign in to StoreNest first.");
      const response = await fetch("/api/facebook/oauth/start", {
        method:"POST",
        headers:{"Content-Type":"application/json","Authorization":"Bearer "+session.access_token},
        body:JSON.stringify({businessId}),
        cache:"no-store"
      });
      const result = await response.json();
      if (!response.ok || typeof result.authorization_url !== "string" ||
          !result.authorization_url.startsWith("https://www.facebook.com/"))
        throw new Error("Facebook authorization is unavailable. Please check your Meta setup.");
      if (current !== epoch) { pending=false; refresh(); return; }
      window.location.assign(result.authorization_url);
    } catch (error) {
      if (current !== epoch) { pending=false; refresh(); return; }
      say(error?.message || "Unable to open Facebook authorization.");
      pending = false;
      button.disabled = false;
    }
  });
  bind(client);
})();
