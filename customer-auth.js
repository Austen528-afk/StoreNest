(() => {
  "use strict";
  const CONFIG = {
    url: "https://cypbjzbagezdelmemuhb.supabase.co",
    key: "sb_publishable_8W8zyYtggQMWoFlnxrzoVA_BUKjQ9va"
  };
  let clientPromise = null;
  let runtimeConfigPromise = null;
  const isPaymentIntegrationPreview = () =>
    /^https?:$/.test(window.location.protocol) && window.location.hostname.includes("git-feat-paystack-main-integration-");

  async function getRuntimeConfig() {
    if (!isPaymentIntegrationPreview()) return CONFIG;
    if (!runtimeConfigPromise) runtimeConfigPromise = fetch("/api/storefront-config", {
      credentials: "same-origin", cache: "no-store", redirect: "error",
      headers: { Accept: "application/json" }
    }).then(async response => {
      if (!response.ok) throw new Error("Payment Preview configuration is unavailable.");
      const config = await response.json();
      if (config?.environment !== "payment-preview"
          || config?.url !== "https://dkslrhxristaoenngegx.supabase.co"
          || typeof config?.publishableKey !== "string"
          || !/^(?:sb_publishable_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9._-]+)$/.test(config.publishableKey)) {
        throw new Error("Payment Preview cannot access this database.");
      }
      return { url: config.url, key: config.publishableKey };
    }).catch(error => { runtimeConfigPromise = null; throw error; });
    return runtimeConfigPromise;
  }

  async function ensureClientLibrary() {
    if (!window.supabase) {
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0";
        script.onload = resolve;
        script.onerror = () => reject(new Error("Unable to load secure sign-in. Check your connection and try again."));
        document.head.appendChild(script);
      });
    }
    if (!window.supabase) throw new Error("Secure sign-in is unavailable.");
  }

  async function getBusinessClient() {
    if (window.StoreNestBusinessClient) return window.StoreNestBusinessClient;
    await ensureClientLibrary();
    const config = await getRuntimeConfig();
    window.StoreNestBusinessClient = window.supabase.createClient(config.url, config.key, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
    return window.StoreNestBusinessClient;
  }

  function hasBusinessSessionStorage(config = CONFIG) {
    try {
      const projectRef = new URL(config.url).hostname.split(".")[0];
      return Boolean(window.localStorage.getItem("sb-" + projectRef + "-auth-token"));
    } catch (_) {
      return false;
    }
  }

  async function getClient() {
    if (window.StoreNestCustomerClient) {
      window.StoreNestMarketplaceActivity?.connect(window.StoreNestCustomerClient);
      return window.StoreNestCustomerClient;
    }
    if (!clientPromise) {
      clientPromise = (async () => {
        await ensureClientLibrary();
        const config = await getRuntimeConfig();
        const customerClient = window.supabase.createClient(config.url, config.key, {
          auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true,
            storageKey: "storenest-customer-auth-v1"
          }
        });

        let selectedClient = customerClient;
        let businessClient = window.StoreNestBusinessClient || null;
        if (!businessClient && hasBusinessSessionStorage(config)) businessClient = await getBusinessClient();
        if (businessClient) {
          const [customerResult, businessResult] = await Promise.all([
            customerClient.auth.getUser(),
            businessClient.auth.getUser()
          ]);
          if (!customerResult.data?.user && businessResult.data?.user) selectedClient = businessClient;
        }

        window.StoreNestCustomerClient = selectedClient;
        window.StoreNestMarketplaceActivity?.connect(selectedClient);
        return selectedClient;
      })().catch(error => {
        clientPromise = null;
        throw error;
      });
    }
    return clientPromise;
  }
  function normalizePhone(value) {
    let digits = String(value || "").trim().replace(/[^0-9+]/g, "");
    if (digits.startsWith("00")) digits = "+" + digits.slice(2);
    else if (digits.startsWith("+")) digits = "+" + digits.slice(1).replace(/\D/g, "");
    else {
      digits = digits.replace(/\D/g, "");
      if (/^0\d{9}$/.test(digits)) digits = "+27" + digits.slice(1);
      else if (/^27\d{9}$/.test(digits)) digits = "+" + digits;
      else digits = "+" + digits;
    }
    return /^\+[1-9]\d{7,14}$/.test(digits) ? digits : "";
  }

  function normalizeEmail(value) {
    return String(value || "").trim().toLowerCase();
  }

  async function sendCode(method, value) {
    const client = await getClient();
    if (method === "email") {
      const email = normalizeEmail(value);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");
      const result = await client.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
      if (result.error) throw result.error;
      return { method, destination: email };
    }
    const phone = normalizePhone(value);
    if (!phone) throw new Error("Enter a valid phone number, such as 072 123 4567 or +27 72 123 4567.");
    const result = await client.auth.signInWithOtp({ phone, options: { shouldCreateUser: true } });
    if (result.error) {
      if (/unsupported phone provider/i.test(result.error.message || "")) {
        throw new Error("Phone codes are not enabled yet because this project has no SMS provider configured. Choose Email to receive your confirmation code.");
      }
      throw result.error;
    }
    return { method: "phone", destination: phone };
  }

  async function verifyCode(method, destination, token) {
    const client = await getClient();
    const code = String(token || "").trim().replace(/\s/g, "");
    if (!/^\d{6,8}$/.test(code)) throw new Error("Enter the confirmation code you received.");
    const input = method === "email"
      ? { email: normalizeEmail(destination), token: code, type: "email" }
      : { phone: normalizePhone(destination), token: code, type: "sms" };
    const result = await client.auth.verifyOtp(input);
    if (result.error) throw result.error;
    return result.data;
  }

  function normalizeAuthDestination(method, value) {
    if (method === "email") {
      const email = normalizeEmail(value);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");
      return email;
    }
    const phone = normalizePhone(value);
    if (!phone) throw new Error("Enter a valid phone number, such as 072 123 4567 or +27 72 123 4567.");
    return phone;
  }

  function phoneProviderError(error) {
    if (/unsupported phone provider|phone provider is not enabled/i.test(error?.message || "")) {
      return new Error("Phone confirmation codes are not enabled yet because this project has no SMS provider configured. Choose Email or ask the store owner to enable an SMS provider.");
    }
    return error;
  }

  async function createAccount(method, value, password, metadata = {}) {
    const client = await getClient();
    const destination = normalizeAuthDestination(method, value);
    const secret = String(password || "");
    if (secret.length < 8) throw new Error("Choose a password with at least 8 characters.");
    const options = { data: metadata && typeof metadata === "object" ? metadata : {} };
    if (method === "phone") options.channel = "sms";
    const credentials = method === "email"
      ? { email: destination, password: secret, options }
      : { phone: destination, password: secret, options };
    const result = await client.auth.signUp(credentials);
    if (result.error) throw phoneProviderError(result.error);
    return { method, destination, user: result.data?.user || null, session: result.data?.session || null };
  }

  async function resendConfirmation(method, destination) {
    const client = await getClient();
    const value = normalizeAuthDestination(method, destination);
    const input = method === "email"
      ? { type: "signup", email: value }
      : { type: "sms", phone: value };
    const result = await client.auth.resend(input);
    if (result.error) throw phoneProviderError(result.error);
    return { method, destination: value };
  }

  async function sendExistingAccountCode(method, value) {
    const client = await getClient();
    const destination = normalizeAuthDestination(method, value);
    const result = method === "email"
      ? await client.auth.signInWithOtp({ email: destination, options: { shouldCreateUser: false } })
      : await client.auth.signInWithOtp({ phone: destination, options: { shouldCreateUser: false } });
    if (result.error) throw phoneProviderError(result.error);
    return { method, destination };
  }

  async function updatePassword(password) {
    const client = await getClient();
    const secret = String(password || "");
    if (secret.length < 8) throw new Error("Choose a password with at least 8 characters.");
    const result = await client.auth.updateUser({ password: secret });
    if (result.error) throw result.error;
    return result.data?.user || null;
  }

  async function signInWithPassword(method, value, password) {
    const client = await getClient();
    const destination = normalizeAuthDestination(method, value);
    const secret = String(password || "");
    if (!secret) throw new Error("Enter your password.");
    const credentials = method === "email"
      ? { email: destination, password: secret }
      : { phone: destination, password: secret };
    const result = await client.auth.signInWithPassword(credentials);
    if (result.error) throw phoneProviderError(result.error);
    return result.data;
  }

  async function getProfile(userId) {
    const client = await getClient();
    const id = userId || (await client.auth.getUser()).data?.user?.id;
    if (!id) return null;
    const { data, error } = await client
      .from("customer_profiles")
      .select("user_id,profile_name,place,exact_address,contact_email,contact_phone,created_at,updated_at")
      .eq("user_id", id)
      .maybeSingle();
    if (error) throw error;
    return data || null;
  }

  async function saveProfile(user, fields) {
    if (!user?.id) throw new Error("Confirm your email or phone before saving your profile.");
    const profileName = String(fields?.profile_name || "").trim();
    const place = String(fields?.place || "").trim();
    const exactAddress = String(fields?.exact_address || "").trim();
    const contactEmail = normalizeEmail(fields?.contact_email ?? user.email ?? "");
    const rawContactPhone = String(fields?.contact_phone ?? user.phone ?? "").trim();
    const contactPhone = rawContactPhone ? normalizePhone(rawContactPhone) : "";
    if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) throw new Error("Enter a valid email address.");
    if (rawContactPhone && !contactPhone) throw new Error("Enter a valid phone number, such as 072 123 4567 or +27 72 123 4567.");
    if (profileName.length < 2 || profileName.length > 100) throw new Error("Profile name must be between 2 and 100 characters.");
    if (place.length < 2 || place.length > 120) throw new Error("Place must be between 2 and 120 characters.");
    if (exactAddress.length > 280) throw new Error("Exact address must be 280 characters or fewer.");
    const client = await getClient();
    const row = {
      user_id: user.id,
      profile_name: profileName,
      place,
      exact_address: exactAddress || null,
      contact_email: contactEmail,
      contact_phone: contactPhone,
      updated_at: new Date().toISOString()
    };
    const { data, error } = await client
      .from("customer_profiles")
      .upsert(row, { onConflict: "user_id" })
      .select("user_id,profile_name,place,exact_address,contact_email,contact_phone,created_at,updated_at")
      .single();
    if (error) throw error;
    const userMetadata = {
      ...(user.user_metadata || {}),
      profile_name: profileName,
      full_name: profileName
    };
    const metadataResult = await client.auth.updateUser({ data: userMetadata });
    if (metadataResult.error) console.warn("StoreNest profile name fallback sync failed:", metadataResult.error.message);
    return data;
  }

  window.StoreNestCustomerAuth = { getClient, getBusinessClient, normalizePhone, normalizeEmail, sendCode, verifyCode, createAccount, resendConfirmation, sendExistingAccountCode, signInWithPassword, updatePassword, getProfile, saveProfile };
})();
