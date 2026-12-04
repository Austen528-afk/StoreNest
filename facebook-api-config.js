(() => {
  "use strict";

  const byId = (id) => document.getElementById(id);
  const editor = byId("facebookAdminConfigEditor");
  const notice = byId("facebookAdminConfigNotice");
  const statusText = byId("facebookConfigStatusText");
  const statusCaption = byId("facebookConfigStatusCaption");
  const statusIndicator = byId("facebookConfigStatusIndicator");
  const appIdInput = byId("facebookAppId");
  const secretInput = byId("facebookAppSecret");
  const redirectInput = byId("facebookRedirect");
  const saveButton = byId("facebookSaveConfiguration");
  const resultMessage = byId("facebookConfigMessage");

  if (!editor || !notice || !saveButton) return;

  let client = null;
  let authorizedAdmin = false;
  let configured = false;
  let loading = false;
  let authorizationEpoch = 0;

  function showMessage(message, isError = false) {
    resultMessage.textContent = message;
    resultMessage.classList.toggle("error", isError);
    resultMessage.classList.toggle("success", !isError);
    resultMessage.hidden = !message;
  }

  function refreshSaveButton() {
    const validAppId = /^[0-9]{5,30}$/.test(appIdInput.value.trim());
    const hasSecret = secretInput.value.length > 0;
    saveButton.disabled = loading || !authorizedAdmin || !validAppId || (!configured && !hasSecret);
  }

  function showConfiguredStatus(row) {
    configured = Boolean(row?.is_configured);
    statusText.textContent = configured ? "Configured" : "Not Configured";
    statusCaption.textContent = "Live configuration status";
    statusIndicator.classList.toggle("status-connected", configured);
    statusIndicator.classList.toggle("status-not-connected", !configured);
    appIdInput.value = typeof row?.meta_app_id === "string" ? row.meta_app_id : "";
    redirectInput.value = typeof row?.oauth_redirect_url === "string" ? row.oauth_redirect_url : "";
    secretInput.value = "";
    secretInput.placeholder = configured ? "Leave blank to keep saved secret" : "Enter Meta App Secret";
    refreshSaveButton();
  }

  async function verifyAdminAndLoad(clientInstance) {
    if (!clientInstance || loading || authorizedAdmin) return;
    loading = true;
    const requestEpoch = authorizationEpoch;
    refreshSaveButton();
    try {
      const { data, error } = await clientInstance.rpc("get_facebook_api_configuration_status");
      if (requestEpoch !== authorizationEpoch) return;
      if (error) {
        notice.textContent = "Facebook API credentials are managed by authorized StoreNest administrators.";
        return;
      }
      const row = Array.isArray(data) ? data[0] : data;
      if (!row || typeof row.is_configured !== "boolean" || typeof row.oauth_redirect_url !== "string") {
        notice.textContent = "Configuration permissions could not be verified. Editing is unavailable.";
        return;
      }
      authorizedAdmin = true;
      notice.hidden = true;
      editor.hidden = false;
      showConfiguredStatus(row);
    } catch (_error) {
      notice.textContent = "Configuration permissions could not be verified. Editing is unavailable.";
    } finally {
      loading = false;
      refreshSaveButton();
      if (requestEpoch !== authorizationEpoch && client && !authorizedAdmin) verifyAdminAndLoad(client);
    }
  }

  appIdInput.addEventListener("input", refreshSaveButton);
  secretInput.addEventListener("input", refreshSaveButton);

  saveButton.addEventListener("click", async () => {
    if (!authorizedAdmin || !client || loading) return;
    const metaAppId = appIdInput.value.trim();
    const metaAppSecret = secretInput.value;
    if (!/^[0-9]{5,30}$/.test(metaAppId)) {
      showMessage("Enter a valid Meta App ID.", true);
      return;
    }
    if (!configured && !metaAppSecret) {
      showMessage("Enter the Meta App Secret to configure Facebook.", true);
      return;
    }
    loading = true;
    saveButton.disabled = true;
    showMessage("");
    try {
      const { data, error } = await client.rpc("save_facebook_api_configuration", {
        p_meta_app_id: metaAppId,
        p_meta_app_secret: metaAppSecret || null
      });
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      if (!row || typeof row.is_configured !== "boolean" || !row.is_configured) {
        throw new Error("The configuration was not confirmed. Please retry.");
      }
      showConfiguredStatus(row);
      showMessage("Facebook API configuration saved securely.", false);
    } catch (error) {
      showMessage(error?.message || "Configuration could not be saved. Please retry.", true);
    } finally {
      secretInput.value = "";
      loading = false;
      refreshSaveButton();
    }
  });

  function clearAdminConfiguration() {
    authorizationEpoch += 1;
    authorizedAdmin = false;
    configured = false;
    editor.hidden = true;
    notice.hidden = false;
    appIdInput.value = "";
    secretInput.value = "";
    redirectInput.value = "";
    statusText.textContent = "Not Configured";
    statusCaption.textContent = "Access not verified";
    statusIndicator.classList.toggle("status-connected", false);
    statusIndicator.classList.toggle("status-not-connected", true);
    refreshSaveButton();
  }

  function attachClient(clientInstance) {
    client = clientInstance || null;
    if (!client) return;
    verifyAdminAndLoad(client);
    if (client.auth?.onAuthStateChange) {
      client.auth.onAuthStateChange((event) => {
        if (event === "SIGNED_OUT") clearAdminConfiguration();
        if (event === "SIGNED_IN" && !authorizedAdmin) {
          authorizationEpoch += 1;
          notice.hidden = false;
          editor.hidden = true;
          verifyAdminAndLoad(client);
        }
      });
    }
  }

  window.addEventListener("storenest:business-client-ready", (event) => {
    attachClient(event.detail?.client || window.StoreNestBusinessClient || null);
  });

  if (window.StoreNestBusinessClient) attachClient(window.StoreNestBusinessClient);
})();
