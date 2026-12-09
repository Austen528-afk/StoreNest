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
      ${option(name, "online", "Pay online", "Pay StoreNest using EFT, PayShap or Ozow.")}
    </fieldset>
    <fieldset class="checkout-payments payment-online-section" hidden disabled>
      <legend>Choose Payment Method</legend>
      <button type="button" class="payment-method-button payment-eft-button"><span><strong>EFT (Bank Transfer)</strong><small>View StoreNest banking details</small></span><span aria-hidden="true">›</span></button>
      <button type="button" class="payment-method-button payment-payshap-button"><span><strong>PayShap</strong><small>Fast bank payment (coming soon)</small></span><span aria-hidden="true">›</span></button>

      <button type="button" class="payment-method-button payment-ozow-button"><span><strong>Ozow</strong><small>${booking ? "Secure online bank payment (coming soon)" : "Simulate a bank payment"}</small></span><span aria-hidden="true">›</span></button>

      <p class="payment-online-notice" role="status" hidden></p>
    </fieldset>`;
    this.addEventListener("change", () => this.refresh());
    this.querySelector(".payment-eft-button").addEventListener("click", () => {
      if (!this.hasAttribute("booking")) {
        this.dispatchEvent(new CustomEvent("storenest:payment-step", {
          bubbles: true, detail: { method: "EFT" }
        }));
      } else {
        this.showUnavailable("EFT");
      }
    });
    this.querySelector(".payment-payshap-button").addEventListener("click", () => this.showUnavailable("PayShap"));
    this.querySelector(".payment-ozow-button").addEventListener("click", () => {
      if (booking) return this.showUnavailable("Ozow");
      this.dispatchEvent(new CustomEvent("storenest:payment-step", {
        bubbles: true, detail: { method: "Ozow" }
      }));
    });

  }
  showUnavailable(method) {
    const notice = this.querySelector('[role="status"]');
    notice.textContent = method + " instructions are not available yet.";
    notice.hidden = false;
  }

  refresh() {
    const panel = this.querySelector(".payment-online-section");
    const online = this.querySelector('[value="online"]').checked;
    panel.hidden = panel.disabled = !online;
    this.querySelector('[role="status"]').hidden = true;
  }
}
customElements.define("storenest-payment-selection", StoreNestPaymentSelection);
