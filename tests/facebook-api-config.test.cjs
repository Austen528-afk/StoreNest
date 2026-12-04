const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "facebook-api-config.js"), "utf8");
const migration = fs.readFileSync(path.join(__dirname, "..", "supabase", "migrations", "20261204150000_facebook_api_configuration.sql"), "utf8");

function createElement() {
  const listeners = {};
  const classes = new Set();
  return {
    hidden: false,
    disabled: false,
    value: "",
    textContent: "",
    placeholder: "",
    listeners,
    classList: {
      toggle(name, force) {
        if (force === undefined ? !classes.has(name) : force) classes.add(name);
        else classes.delete(name);
      },
      contains(name) { return classes.has(name); }
    },
    addEventListener(type, callback) { listeners[type] = callback; },
    async fire(type, event = {}) { return listeners[type]?.(event); }
  };
}

function mount(client) {
  const ids = [
    "facebookAdminConfigEditor", "facebookAdminConfigNotice", "facebookConfigStatusText",
    "facebookConfigStatusCaption", "facebookConfigStatusIndicator", "facebookAppId",
    "facebookAppSecret", "facebookRedirect", "facebookSaveConfiguration", "facebookConfigMessage"
  ];
  const elements = Object.fromEntries(ids.map((id) => [id, createElement()]));
  elements.facebookAdminConfigEditor.hidden = true;
  elements.facebookConfigMessage.hidden = true;
  const windowListeners = {};
  const window = {
    StoreNestBusinessClient: null,
    addEventListener(type, callback) { windowListeners[type] = callback; }
  };
  const document = { getElementById: (id) => elements[id] || null };
  vm.runInNewContext(source, { document, window });
  windowListeners["storenest:business-client-ready"]({ detail: { client } });
  return elements;
}

async function tick() {
  await new Promise((resolve) => setImmediate(resolve));
}

test("authorized administrators load, save, and never receive the saved secret", async () => {
  const secret = "synthetic-test-secret";
  const calls = [];
  const client = {
    async rpc(name, args) {
      calls.push({ name, args });
      if (name === "get_facebook_api_configuration_status") {
        return { data: [{ is_configured: false, meta_app_id: null, oauth_redirect_url: "https://storenest-eight.vercel.app/api/facebook/oauth/callback" }] };
      }
      return { data: [{ is_configured: true, meta_app_id: "1234567890", oauth_redirect_url: "https://storenest-eight.vercel.app/api/facebook/oauth/callback" }] };
    }
  };
  const elements = mount(client);
  await tick();
  assert.equal(elements.facebookAdminConfigEditor.hidden, false);
  assert.equal(elements.facebookConfigStatusText.textContent, "Not Configured");
  elements.facebookAppId.value = "1234567890";
  elements.facebookAppSecret.value = secret;
  await elements.facebookAppId.fire("input");
  assert.equal(elements.facebookSaveConfiguration.disabled, false);
  await elements.facebookSaveConfiguration.fire("click");
  await tick();
  assert.equal(calls[1].name, "save_facebook_api_configuration");
  assert.equal(calls[1].args.p_meta_app_secret, secret);
  assert.equal(elements.facebookAppSecret.value, "");
  assert.equal(elements.facebookConfigStatusText.textContent, "Configured");
  assert.equal(elements.facebookRedirect.value, "https://storenest-eight.vercel.app/api/facebook/oauth/callback");
});

test("business owners cannot reveal the editor or call save", async () => {
  const calls = [];
  const client = { async rpc(name) { calls.push(name); return { data: null, error: { code: "42501" } }; } };
  const elements = mount(client);
  await tick();
  assert.equal(elements.facebookAdminConfigEditor.hidden, true);
  assert.equal(elements.facebookSaveConfiguration.disabled, true);
  await elements.facebookSaveConfiguration.fire("click");
  assert.deepEqual(calls, ["get_facebook_api_configuration_status"]);
});

test("configured status does not populate a saved secret in the browser", async () => {
  const client = {
    async rpc() {
      return { data: [{ is_configured: true, meta_app_id: "1234567890", oauth_redirect_url: "https://storenest-eight.vercel.app/api/facebook/oauth/callback" }] };
    }
  };
  const elements = mount(client);
  await tick();
  assert.equal(elements.facebookConfigStatusText.textContent, "Configured");
  assert.equal(elements.facebookAppId.value, "1234567890");
  assert.equal(elements.facebookAppSecret.value, "");
});

test("database functions enforce platform-admin access and only store the secret in Vault", () => {
  assert.match(migration, /private\.platform_admin_users/);
  assert.match(migration, /errcode = '42501'/);
  assert.match(migration, /vault\.create_secret/);
  assert.match(migration, /vault\.update_secret/);
  assert.match(migration, /enable row level security/);
  assert.match(migration, /revoke all on table private\.facebook_api_configuration from public, anon, authenticated, service_role/);
  assert.doesNotMatch(migration, /decrypted_secrets/);
  assert.match(migration, /grant execute on function public\.save_facebook_api_configuration\(text, text\) to authenticated/);
});

test("signing out removes administrator configuration from the page", async () => {
  let authStateCallback;
  const client = {
    auth: { onAuthStateChange(callback) { authStateCallback = callback; } },
    async rpc() {
      return { data: [{ is_configured: true, meta_app_id: "1234567890", oauth_redirect_url: "https://storenest-eight.vercel.app/api/facebook/oauth/callback" }] };
    }
  };
  const elements = mount(client);
  await tick();
  assert.equal(elements.facebookAdminConfigEditor.hidden, false);
  authStateCallback("SIGNED_OUT");
  assert.equal(elements.facebookAdminConfigEditor.hidden, true);
  assert.equal(elements.facebookAppId.value, "");
  assert.equal(elements.facebookRedirect.value, "");
  assert.equal(elements.facebookSaveConfiguration.disabled, true);
});

test("browser controller has no browser-storage or secret logging path", () => {
  assert.doesNotMatch(source, /localStorage|sessionStorage|console\.(log|warn|error)/);
  assert.match(source, /secretInput\.value = ""/);
});

test("missing configuration stays Not Configured and invalid App IDs cannot be saved", async () => {
  const calls = [];
  const client = {
    async rpc(name) {
      calls.push(name);
      return { data: [{ is_configured: false, meta_app_id: null, oauth_redirect_url: "https://storenest-eight.vercel.app/api/facebook/oauth/callback" }] };
    }
  };
  const elements = mount(client);
  await tick();
  assert.equal(elements.facebookConfigStatusText.textContent, "Not Configured");
  elements.facebookAppId.value = "invalid-app-id";
  elements.facebookAppSecret.value = "synthetic-test-secret";
  await elements.facebookAppId.fire("input");
  assert.equal(elements.facebookSaveConfiguration.disabled, true);
  await elements.facebookSaveConfiguration.fire("click");
  assert.deepEqual(calls, ["get_facebook_api_configuration_status"]);
});
