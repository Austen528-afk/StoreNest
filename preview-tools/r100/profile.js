// Inserted inside setSignedInView on the payment Preview only.
document.getElementById("r100-test")?.remove();
if (profile && user.id === "4de5653f-243d-4fe8-8ef7-d9b8f44388a6") {
  const orderId = "82b6cfa3-3fe8-4594-87d2-0294592bf249";
  const lockName = "storenest-r100-initialize-" + orderId;
  const panel = document.createElement("div");
  panel.id = "r100-test";
  $("profilePanel").append(panel);

  async function eligibleSession() {
    const config = await customerAuth.getSupabaseConfig();
    if (config.environment !== "payment-preview"
        || new URL(config.url).origin !== "https://dkslrhxristaoenngegx.supabase.co") return null;
    const { data: { session } } = await accountClient.auth.getSession();
    if (!session || session.user.id !== user.id || currentUser?.id !== user.id) return null;
    const { data: order, error } = await accountClient.from("storefront_orders")
      .select("id,customer_user_id,subtotal,status,payment_status,payment_method")
      .eq("id", orderId).eq("customer_user_id", user.id).maybeSingle();
    if (error || order?.id !== orderId || order.customer_user_id !== user.id
        || Number(order.subtotal) !== 100 || order.payment_method !== "card"
        || order.status !== "new" || !["unpaid", "pending", "failed"].includes(order.payment_status)) return null;
    const headers = { Authorization: "Bearer " + session.access_token };
    const response = await fetch("/api/paystack/status?orderId=" + orderId, {
      headers, cache: "no-store", redirect: "error", mode: "same-origin"
    });
    if (!response.ok) return null;
    const status = await response.json();
    if (status.orderId !== orderId || status.paymentMethod !== "card" || status.orderStatus !== "new"
        || !["payment_failed", "abandoned"].includes(status.paymentState) || currentUser?.id !== user.id || !panel.isConnected) return null;
    return { headers, paymentState: status.paymentState };
  }

  async function showButton() {
    if (!navigator.locks) return;
    const eligible = await eligibleSession();
    if (!eligible) return;
    const submissionKey = eligible.paymentState === "abandoned" ? lockName + "-after-abandoned" : lockName;
    if (localStorage.getItem(submissionKey)) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "primary";
    button.textContent = "Initialize R100 Test";
    const result = document.createElement("p");
    result.setAttribute("role", "status");
    panel.append(button, result);
    button.addEventListener("click", async () => {
      if (button.disabled) return;
      button.disabled = true;
      result.textContent = "Checking order eligibility…";
      let dispatched = false;
      try {
        await navigator.locks.request(lockName, async () => {
          if (localStorage.getItem(submissionKey)) {
            result.textContent = "This test has already been submitted from this browser.";
            return;
          }
          const session = await eligibleSession();
          if (!session || session.paymentState !== eligible.paymentState) {
            result.textContent = "The session or order is no longer eligible.";
            return;
          }
          // Persist before dispatch. A lost response must never prompt an automatic retry.
          localStorage.setItem(submissionKey, "submitted");
          dispatched = true;
          result.textContent = "Initializing…";
          const response = await fetch("/api/paystack/initialize", {
            method: "POST", mode: "same-origin", redirect: "error", cache: "no-store",
            headers: { ...session.headers, "Content-Type": "application/json" }, body: JSON.stringify({ orderId })
          });
          const body = await response.json().catch(() => null);
          const created = response.status === 201 && body?.orderId === orderId
            && body?.paymentState === "awaiting_authorization" && typeof body?.reference === "string"
            && /^https:\/\/checkout\.paystack\.com\//.test(body.authorizationUrl) && new URL(body.authorizationUrl).origin === "https://checkout.paystack.com";
          if (created && currentUser?.id === user.id && panel.isConnected) {
            const link = document.createElement("a");
            link.href = body.authorizationUrl;
            link.textContent = "Open Paystack test checkout";
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            result.textContent = "StoreNest HTTP 201. Checkout session created. ";
            result.append(link);
            // The response is asynchronous, so the browser may block the new tab.
            // Keep the same session link available without repeating initialization.
            try { window.open(link.href, "_blank", "noopener,noreferrer"); } catch { /* Link remains available. */ }
            return;
          }
          const error = /^[a-z][a-z0-9_]{0,79}$/.test(body?.error ?? "") ? " (" + body.error + ")" : "";
          result.textContent = "StoreNest HTTP " + response.status + error
            + ". Checkout session " + (created ? "created." : "unconfirmed.");
        });
      } catch {
        result.textContent = dispatched ? "Response unavailable. Checkout session unconfirmed."
          : "Eligibility check unavailable. No initialization submitted.";
      }
    });
  }
  void showButton().catch(() => {});
}
