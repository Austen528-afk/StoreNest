/* Shared customer payment selector. Existing pay-on-collection behavior stays with the host. */
class StoreNestPaymentSelection extends HTMLElement {
  connectedCallback() {
    if (this.firstElementChild) return;
    const demo = this.isPayShapFixture();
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
      <button type="button" class="payment-method-button payment-payshap-button"><span><strong>PayShap</strong><small>${demo ? "Preview a simulated payment" : "Fast bank payment (coming soon)"}</small></span><span aria-hidden="true">›</span></button>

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
    this.querySelector(".payment-payshap-button").addEventListener("click", () => this.openPayShapDemo());
    this.querySelector(".payment-ozow-button").addEventListener("click", () => {
      if (booking) return this.showUnavailable("Ozow");
      this.dispatchEvent(new CustomEvent("storenest:payment-step", {
        bubbles: true, detail: { method: "Ozow" }
      }));
    });

  }
  // Only the intercepted loopback fixture supplies this page and synthetic order.
  // Never derive eligibility from a query parameter, storage or customer input.
  isPayShapFixture() {
    return location.protocol === "http:" && location.hostname === "127.0.0.1" &&
      location.pathname === "/__tests__/payshap-checkout.html" &&
      !!this.closest("#checkoutForm[data-synthetic-checkout]");
  }

  openPayShapDemo() {
    const form = this.closest("#checkoutForm");
    const total = form?.querySelector("#checkoutTotal")?.textContent;
    const rows = form?.querySelectorAll("#checkoutSummary .checkout-summary-row");
    if (!this.isPayShapFixture() || form.hidden ||
        !this.querySelector('[value="online"]').checked ||
        !rows?.length || !/^R\d+\.\d{2}$/.test(total) ||
        total !== form.querySelector("#checkoutSubmitTotal")?.textContent) {
      return this.showUnavailable("PayShap");
    }
    if (document.querySelector("dialog.sn-payshap")) return;
    const dialog = document.createElement("dialog");
    dialog.className = "sn-payshap";
    dialog.setAttribute("aria-labelledby", "sn-payshap-heading");
    dialog.innerHTML = `
      <header>
        <button type="button" data-back autofocus>← Back to payment methods</button>
        <div><h2 id="sn-payshap-heading">PayShap</h2><strong>Simulation</strong></div>
        <p>Demo only. No real payment is being processed.</p>
      </header>
      <div class="ps-body">
        <section>
          <h3>Order summary</h3>
          <div data-items></div>
          <div class="ps-total">Total <strong></strong></div>
        </section>
        <div class="ps-status" role="status">
          <strong>Awaiting payment confirmation</strong>
          <p>In live checkout, StoreNest updates this status after verifying payment.</p>
        </div>
        <dl>
          <div><dt>Receiving destination</dt><dd>StoreNest demo · Cannot receive funds</dd></div>
          <div><dt>Payment reference</dt><dd>DEMO ONLY · DO NOT PAY</dd></div>
        </dl>
        <section>
          <h3>How it works · Demonstration only</h3>
          <ol>
            <li>Open your banking app.</li>
            <li>Select PayShap.</li>
            <li>Enter the approved StoreNest destination.</li>
            <li>Enter the exact order total.</li>
            <li>Enter the assigned reference if your bank supports it. Reference formats vary by bank.</li>
            <li>Authorise the payment in your banking app.</li>
            <li>Return to StoreNest and wait for verification.</li>
          </ol>
        </section>
        <button type="button" data-cancel>Cancel payment</button>
      </div>`;
    for (const row of rows) {
      const line = document.createElement("div");
      line.textContent = Array.from(row.children, part => part.textContent).join(" · ");
      dialog.querySelector("[data-items]").append(line);
    }
    dialog.querySelector(".ps-total strong").textContent = total;
    const exit = cancelled => {
      dialog.close();
      dialog.remove();
      this.querySelector(".payment-payshap-button").focus();
      const notice = this.querySelector(".payment-online-notice");
      notice.hidden = !cancelled;
      notice.textContent = cancelled ? "Simulation cancelled. No payment was made." : "";
    };
    dialog.querySelector("[data-back]").onclick = () => exit(false);
    dialog.querySelector("[data-cancel]").onclick = () => exit(true);
    dialog.addEventListener("keydown", event => {
      if (event.key === "Escape") event.stopPropagation();
    });
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      exit(true);
    });
    document.body.append(dialog);
    dialog.showModal();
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
