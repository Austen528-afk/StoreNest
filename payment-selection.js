/* Shared customer payment selector. Hosts handle their existing offline actions. */
class StoreNestPaymentSelection extends HTMLElement {
  connectedCallback() {
    if (this.firstElementChild) return;
    const booking = this.hasAttribute("booking");
    const name = booking ? "appointment_payment" : "payment_method";
    const offline = booking ? "pay_at_appointment" : "pay_on_collection";
    const label = booking ? "Pay at appointment" : "Pay on collection";
    const hint = booking ? "Confirm now and pay at your appointment." : "Pay when you collect your order.";
    const option = (group, value, title, description, checked = false) =>
      `<label class="checkout-payment-option">
        <input type="radio" name="${group}" value="${value}" ${checked ? "checked" : ""}>
        <span><strong>${title}</strong><small>${description}</small></span>
      </label>`;
    this.innerHTML = `<fieldset class="checkout-payments">
      <legend>Payment method</legend>
      ${option(name, offline, label, hint, !booking || this.hasAttribute("confirmed"))}
      ${option(name, "online", "Pay online", "Card or bank payment.")}
    </fieldset>
    <fieldset class="checkout-payments payment-online-section" hidden disabled>
      <legend>Choose Payment Provider</legend>
      ${option("checkout_provider", "Paystack", "Paystack", "Card Payment", true)}
      ${option("checkout_provider", "Ozow", "Ozow", "Bank Payment")}
      <button type="button" class="payment-online-continue">Continue with Paystack</button>
      <p class="payment-online-notice" role="status" hidden></p>
    </fieldset>`;
    this.addEventListener("change", () => this.refresh());
    this.querySelector("button").addEventListener("click", () => {
      const notice = this.querySelector('[role="status"]');
      if (!this.hasAttribute("booking") && this.provider === "Paystack") {
        this.dispatchEvent(new CustomEvent("storenest:paystack-checkout", { bubbles: true }));
        return;
      }
      notice.textContent = this.provider + " payments are currently unavailable.";
      notice.hidden = false;
    });
  }
  get provider() {
    return this.querySelector('[name="checkout_provider"]:checked').value;
  }
  refresh() {
    const panel = this.querySelector(".payment-online-section");
    const online = this.querySelector('[value="online"]').checked;
    panel.hidden = panel.disabled = !online;
    this.querySelector("button").textContent = "Continue with " + this.provider;
    this.querySelector('[role="status"]').hidden = true;
  }
}
customElements.define("storenest-payment-selection", StoreNestPaymentSelection);
