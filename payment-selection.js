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
      <p class="payment-online-guidance">Once StoreNest activates its account, use the displayed banking details to make a manual EFT from your banking app. Arrange a payment reference with StoreNest so the transfer can be identified.</p>
      <button type="button" class="payment-online-continue">Continue with EFT</button>
      <p class="payment-online-notice" role="status" hidden></p>
    </fieldset>`;
    this.addEventListener("change", () => this.refresh());
    this.querySelector(".payment-online-continue").addEventListener("click", async () => {
      const notice = this.querySelector('[role="status"]');
      if (this.provider !== "EFT") {
        notice.textContent = "PayShap instructions are not available yet.";
        notice.hidden = false;
        return;
      }
      const button = this.querySelector(".payment-online-continue");
      button.disabled = true;
      notice.hidden = false;
      notice.textContent = "Loading official StoreNest EFT details…";
      try {
        const client = window.storefrontClient || window.StoreNestCustomerClient ||
          (window.StoreNestCustomerAuth && await window.StoreNestCustomerAuth.getClient());
        if (!client || typeof client.rpc !== "function") throw Error("Banking service unavailable.");
        const response = await client.rpc("get_storenest_eft_receiving_account");
        if (response.error) throw response.error;
        const details = response.data;
        if (!details || !details.bank_name || !details.account_number) {
          notice.textContent = "StoreNest EFT instructions are not activated yet. Do not transfer money.";
          return;
        }
        const entries = [
          ["Bank", details.bank_name],
          ["Account holder", details.account_holder],
          ["Account number", details.account_number],
          ["Account type", details.account_type],
          ["Branch code", details.branch_code]
        ];
        notice.replaceChildren();
        const heading = document.createElement("strong");
        heading.textContent = "StoreNest EFT banking details";
        notice.appendChild(heading);
        entries.forEach(([label, value]) => {
          const line = document.createElement("div");
          line.textContent = label + ": " + String(value || "");
          notice.appendChild(line);
        });
        if (details.instructions) {
          const line = document.createElement("div");
          line.textContent = "Instructions: " + details.instructions;
          notice.appendChild(line);
        }
        const warning = document.createElement("p");
        warning.textContent = "To pay by EFT, open your banking app and transfer the amount to the StoreNest account shown above. The funds go to that bank account, not to HQ. EFT payments are not processed inside StoreNest. This screen does not create or confirm an order, supply an order reference, or verify payment. Arrange an identifiable payment reference with StoreNest before transferring so your payment can be matched to your order.";
        notice.appendChild(warning);
      } catch (_) {
        notice.textContent = "Unable to load verified StoreNest EFT instructions. Please try again later.";
      } finally {
        button.disabled = false;
      }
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
