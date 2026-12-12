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
    if (demo) this.addEventListener("click", event => {
      const next = event.target.closest(".payment-eft-button,.payment-ozow-button,input[type=radio]:not([value=online])");
      if (!next || (!this.pendingDemo && !this.demoBusy)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (this.demoBusy) return;
      this.demoBusy = true;
      this.cancelDemo().then(() => {
        this.demoBusy = false;
        next.click();
      }).catch(() => {
        this.demoBusy = false;
        this.demoError();
      });
    }, true);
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

  demoError() {
    const notice = this.querySelector(".payment-online-notice");
    notice.hidden = false;
    notice.textContent = "Could not update the test payment. Retry before switching methods.";
  }

  async cancelDemo() {
    if (!this.pendingDemo) return;
    const result = await window.storeNestTestAttempt("cancel",this.pendingDemo.id);
    if (!["cancelled","failed","expired"].includes(result.status)) throw Error("Cancellation unavailable");
    this.pendingDemo = null;
  }

  async openPayShapDemo() {
    const form = this.closest("#checkoutForm");
    const total = form?.querySelector("#checkoutTotal")?.textContent;
    const rows = form?.querySelectorAll("#checkoutSummary .checkout-summary-row");
    if (!this.isPayShapFixture() || form.hidden ||
        !this.querySelector('[value="online"]').checked ||
        !rows?.length || !/^R\d+\.\d{2}$/.test(total) ||
        total !== form.querySelector("#checkoutSubmitTotal")?.textContent) {
      return this.showUnavailable("PayShap");
    }
    if (this.demoBusy || document.querySelector("dialog.sn-payshap")) return;
    // A Playwright binding exists only in the database-backed synthetic fixture.
    // Step 2's standalone visual smoke test still works without a database.
    const operation = window.storeNestTestAttempt;
    let attempt;
    if (operation) {
      this.demoBusy = true;
      try {
        attempt = this.pendingDemo
          ? await operation("read",this.pendingDemo.id)
          : await operation("create");
        if (attempt.status !== "pending") {
          this.pendingDemo = null;
          const notice = this.querySelector(".payment-online-notice");
          notice.hidden = false;
          notice.textContent = "This simulation has ended. Start a new test checkout.";
          return;
        }
        this.pendingDemo = attempt;
      } catch {
        this.demoError();
        return;
      } finally { this.demoBusy = false; }
    }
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
    let refreshTimer;
    let closing = false;
    if (attempt) {
      const cents = BigInt(attempt.amountCents);
      dialog.querySelector(".ps-total strong").textContent =
        "R" + (cents / 100n) + "." + String(cents % 100n).padStart(2,"0");
      const details = dialog.querySelector("dl");
      details.querySelector("div:last-child dd").textContent = "DEMO ONLY · DO NOT PAY · " + attempt.reference;
      const expiry = document.createElement("div");
      expiry.innerHTML = "<dt>Test expiry (South African time)</dt><dd><time></time></dd>";
      const time = expiry.querySelector("time");
      time.dateTime = attempt.expiresAt;
      time.textContent = new Date(attempt.expiresAt).toLocaleString("en-ZA", {
        timeZone:"Africa/Johannesburg",dateStyle:"medium",timeStyle:"medium"
      });
      details.append(expiry);
      const refresh = async () => {
        if (!dialog.open || closing) return;
        try {
          const current = await operation("read",attempt.id);
          if (!dialog.open || closing) return;
          if (current.status === "pending") {
            refreshTimer = setTimeout(refresh,Math.max(250,Math.min(15000,Date.parse(current.expiresAt)-Date.now())));
            return;
          }
          this.pendingDemo = null;
          dialog.querySelector(".ps-status").textContent = current.status === "expired"
            ? "Test payment expired. No payment was made." : "Test payment ended. No payment was made.";
          dialog.querySelector("[data-cancel]").hidden = true;
        } catch {
          dialog.querySelector(".ps-status").textContent = "Test status unavailable. Return to payment methods to retry.";
        }
      };
      refreshTimer = setTimeout(refresh,Math.max(250,Math.min(15000,Date.parse(attempt.expiresAt)-Date.now())));
    }
    const exit = async cancelled => {
      if (closing) return;
      closing = true;
      clearTimeout(refreshTimer);
      if (cancelled && this.pendingDemo) {
        try { await this.cancelDemo(); }
        catch {
          dialog.querySelector(".ps-status").textContent = "Cancellation could not be confirmed. Please retry.";
          closing = false;
          return;
        }
      }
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
