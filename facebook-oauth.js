(() => {
  "use strict";
  const button = document.getElementById("facebookConnectButton");
  const message = document.getElementById("facebookOAuthMessage");
  const businessSelector = document.getElementById("businessSelect");
  const previewLabel = document.querySelector('[aria-labelledby="facebookAuthorizationHeading"] .social-preview-label');
  if (!button || !message || !businessSelector) return;
  let client = window.StoreNestBusinessClient || null;
  let ready = false;
  let pending = false;
  const say = (text) => { message.textContent = text; };
  function updateButton() {
    button.disabled = !ready || pending || !client || !businessSelector.value;
  }
  async function checkAvailability() {
    ready = false;
    updateButton();
    try {
      const result = await fetch("/api/facebook/oauth/start", {cache:"no-store"});
      const status = await result.json();
      ready = result.ok && status.available === true;
      if (previewLabel) previewLabel.textContent = ready ? "READY" : "PREVIEW ONLY";
      say(ready ? "Ready to authorize Facebook. Page selection will follow." :
        "Facebook authorization is not enabled yet. Meta Login configuration and secure server access are required.");
    } catch {
      say("Facebook authorization is temporarily unavailable.");
    }
    updateButton();
  }
  window.addEventListener("storenest:business-client-ready", (event) => {
    client = event.detail?.client || window.StoreNestBusinessClient || null;
    updateButton();
  });
  businessSelector.addEventListener("change", updateButton);
  button.addEventListener("click", async () => {
    if (!ready || pending || !client || !businessSelector.value) return;
    pending = true;
    updateButton();
    say("Opening Facebook authorization…");
    try {
      const {data:{session},error} = await client.auth.getSession();
      if (error || !session?.access_token) throw new Error("Sign in to StoreNest first.");
      const response = await fetch("/api/facebook/oauth/start", {
        method:"POST",
        headers:{"Content-Type":"application/json","Authorization":"Bearer "+session.access_token},
        body:JSON.stringify({businessId:businessSelector.value}),
        cache:"no-store"
      });
      const result = await response.json();
      if (!response.ok || typeof result.authorization_url !== "string" ||
          !result.authorization_url.startsWith("https://www.facebook.com/"))
        throw new Error("Facebook authorization is unavailable. Please check your Meta setup.");
      window.location.assign(result.authorization_url);
    } catch (error) {
      say(error?.message || "Unable to open Facebook authorization.");
      pending = false;
      updateButton();
    }
  });
  updateButton();
  checkAvailability();
})();
