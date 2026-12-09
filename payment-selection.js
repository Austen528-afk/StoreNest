/* Shared customer payment selector. Existing pay-on-collection behavior stays with the host. */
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
      ${option(name, "online", "Pay online", "Pay directly to StoreNest using EFT or PayShap.")}
    </fieldset>
    <fieldset class="checkout-payments payment-online-section" hidden disabled>
      <legend>Choose Payment Method</legend>
      ${option("checkout_provider", "EFT", "EFT (Bank Transfer)", "Transfer from your bank using your order reference.", true)}
      ${option("checkout_provider", "PayShap", "PayShap", "Fast bank payment to StoreNest, subject to bank support.")}
      <p class="payment-online-guidance">Your payment reference and verified StoreNest banking instructions will be provided when this payment method is activated. Never pay before the instructions are available.</p>
      <button type="button" class="payment-online-continue">Continue with EFT</button>
      <p class="payment-online-notice" role="status" hidden></p>
    </fieldset>`;
    this.addEventListener("change", () => this.refresh());
    this.querySelector(".payment-online-continue").addEventListener("click", () => {
      const notice = this.querySelector('[role="status"]');
      if (this.provider === "EFT" && !this.hasAttribute("booking")) {
        notice.hidden = true;
        this.dispatchEvent(new CustomEvent("storenest:eft-step", { bubbles: true }));
        return;
      }
      notice.textContent = this.provider + " payment instructions are not available yet.";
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
    this.querySelector(".payment-online-continue").textContent = "Continue with " + this.provider;
    this.querySelector('[role="status"]').hidden = true;
  }
}
customElements.define("storenest-payment-selection", StoreNestPaymentSelection);
