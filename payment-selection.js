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
      ${option(name, "online", "Pay online", booking ? "Pay StoreNest using EFT, PayShap or Ozow." : "Choose a bank payment method.")}
    </fieldset>
    <fieldset class="checkout-payments payment-online-section" hidden disabled>
      <legend>Choose Payment Method</legend>
      <button type="button" class="payment-method-button payment-eft-button"><span><strong>EFT (Bank Transfer)</strong><small>View StoreNest banking details</small></span><span aria-hidden="true">›</span></button>
      <button type="button" class="payment-method-button payment-payshap-button"><span><strong>PayShap</strong><small>${demo ? "Preview a simulated payment" : "Fast bank payment (coming soon)"}</small></span><span aria-hidden="true">›</span></button>

      <button type="button" class="payment-method-button payment-ozow-button"><span><strong>Ozow</strong><small>${booking ? "Secure online bank payment (coming soon)" : "Simulate a bank payment"}</small></span><span aria-hidden="true">›</span></button>

      ${booking ? "" : `<div class="callpay-option">
        <button type="button" class="payment-method-button payment-callpay-button" aria-expanded="false">
          <span><strong>Callpay EFTsecure</strong><small>Online bank transfer · Coming soon</small></span>
          <span aria-hidden="true">⌄</span>
        </button>
        <div class="callpay-details" hidden>
          <div>Order total <strong></strong></div>
          <p>Pay from your bank account using online banking. This method is currently unavailable.</p>
          <button type="button" class="payment-online-continue" disabled>Continue with Callpay</button>
          <small aria-live="polite"></small>
        </div>
      </div>`}
      <p class="payment-online-notice" role="status" hidden></p>
    </fieldset>`;
    if (!booking) this.setupCallpay();
    if (demo) this.addEventListener("click", event => {
      const next = event.target.closest(".payment-eft-button,.payment-ozow-button,input[type=radio]:not([value=online])");
      if (!next || (!this.pendingDemo && !this.demoBusy)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (this.demoBusy) return;
      if (this.pendingDemo?.status === "matched") {
        const note = this.querySelector(".payment-online-notice");
        note.hidden = false;
        note.textContent = "This order already has a PayShap confirmation. Open PayShap to check its status.";
        return;
      }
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
  setupCallpay() {
    const form = this.closest("#checkoutForm");
    const option = this.querySelector(".payment-callpay-button");
    const panel = this.querySelector(".callpay-details");
    const start = panel.querySelector("button");
    const status = panel.querySelector("small");
    // Only the intercepted Playwright fixture supplies an in-memory receiver.
    // No live payment action, request, redirect or order submission exists here.
    const fixture = location.origin === "http://127.0.0.1:8400" &&
      location.pathname === "/__tests__/callpay-checkout.html" &&
      form?.hasAttribute("data-synthetic-checkout");
    const amount = () => {
      const total = form?.querySelector("#checkoutTotal")?.textContent;
      return form && !form.hidden && form.querySelector("#checkoutSummary .checkout-summary-row") &&
        /^R[0-9]+[.][0-9]{2}$/.test(total) && total !== "R0.00" &&
        total === form.querySelector("#checkoutSubmitTotal")?.textContent ? total : null;
    };
    let revision = 0;
    const observer = new MutationObserver(() => close());
    const close = () => {
      observer.disconnect();
      revision++;
      option.setAttribute("aria-expanded", "false");
      panel.hidden = true;
      start.disabled = true;
      status.textContent = "";
    };
    this.closeCallpay = close;
    this.addEventListener("click", event => {
      if (event.target.closest(".payment-method-button:not(.payment-callpay-button)")) close();
    }, true);
    option.onclick = () => {
      if (!panel.hidden) return close();
      this.querySelector(".payment-online-notice").hidden = true;
      const total = amount();
      panel.querySelector("strong").textContent = total || "Unavailable";
      option.setAttribute("aria-expanded", "true");
      panel.hidden = false;
      if (form) {
        observer.observe(form, {attributes:true, attributeFilter:["hidden"]});
        for (const node of form.querySelectorAll("#checkoutSummary,#checkoutTotal,#checkoutSubmitTotal"))
          observer.observe(node, {childList:true, characterData:true, subtree:true});
      }
      if (fixture && typeof window.simulateCallpay === "function" && total) {
        start.textContent = "Simulate payment";
        start.disabled = false;
      }
      panel.scrollIntoView({block:"nearest"});
    };
    if (fixture) start.onclick = async () => {
      const total = amount();
      if (!total || panel.hidden || start.disabled || !this.querySelector('[value="online"]').checked ||
          total !== panel.querySelector("strong").textContent) return;
      start.disabled = true;
      const current = revision;
      status.textContent = "Running simulation…";
      let result;
      try { result = await window.simulateCallpay(total); } catch { result = "rejected"; }
      if (current === revision) status.textContent = result === "recorded"
        ? "Simulation complete. No money moved or order placed."
        : "Simulation failed. No payment was made.";
    };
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
    if (result.status === "matched") this.pendingDemo = result;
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
        if (attempt.status !== "pending" && attempt.status !== "matched") {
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
    let resume;
    if (attempt) {
      const cents = BigInt(attempt.amountCents);
      dialog.querySelector(".ps-total strong").textContent =
        "R" + (cents / 100n) + "." + String(cents % 100n).padStart(2,"0");
      const details = dialog.querySelector("dl");
      details.querySelector(":scope > div:last-child > dd").textContent = "DEMO ONLY · DO NOT PAY · " + attempt.reference;
      const expiry = document.createElement("div");
      expiry.innerHTML = "<dt>Test expiry (South African time)</dt><dd><time></time></dd>";
      const time = expiry.querySelector("time");
      time.dateTime = attempt.expiresAt;
      time.textContent = new Date(attempt.expiresAt).toLocaleString("en-ZA", {
        timeZone:"Africa/Johannesburg",dateStyle:"medium",timeStyle:"medium"
      });
      details.append(expiry);
      const status = dialog.querySelector(".ps-status");
      const messages = {
        pending:["Awaiting payment confirmation","StoreNest will check this test payment automatically."],
        verifying:["Payment verification in progress","StoreNest is checking the incoming payment."],
        verified:["Payment verified successfully","Test payment confirmed. No money has moved."],
        expired:["Test payment expired","Return to payment methods to start again."],
        cancelled:["Payment cancelled","This test payment has been closed."],
        review:["Payment requires review","StoreNest needs to check this payment. Please do not pay again."],
        unavailable:["Verification temporarily unavailable","StoreNest will retry automatically."]
      };
      const display = current => {
        const state = current.verification || current.status;
        const [heading,detail] = messages[state] || messages.unavailable;
        if (status.dataset.state !== state) {
          status.dataset.state = state;
          const label = document.createElement("strong");
          const note = document.createElement("p");
          label.textContent = heading;
          note.textContent = detail;
          status.replaceChildren(label,note);
        }
        dialog.querySelector("[data-cancel]").hidden = current.status !== "pending";
        dialog.querySelector(".ps-body > section:last-of-type").hidden = state !== "pending";
        expiry.hidden = current.status === "matched";
        if (current.status === "matched") this.pendingDemo = current;
        if (["expired","cancelled","failed"].includes(current.status)) this.pendingDemo = null;
      };
      display(attempt);
      const refresh = async () => {
        if (!dialog.open || closing) return;
        let current;
        try { current = await operation("read",attempt.id); }
        catch { current = {status:"unavailable"}; }
        if (!dialog.open || closing) return;
        display(current);
        if (["expired","cancelled","failed"].includes(current.status)) return;
        refreshTimer = setTimeout(refresh,current.status==="unavailable"?1000:250);
      };
      resume = refresh;
      refreshTimer = setTimeout(refresh,250);
    }
    const exit = async cancelled => {
      if (closing) return;
      closing = true;
      clearTimeout(refreshTimer);
      if (cancelled && this.pendingDemo?.status==="matched") cancelled=false;
      if (cancelled && this.pendingDemo) {
        try { await this.cancelDemo(); }
        catch {
          dialog.querySelector(".ps-status").textContent = "Cancellation could not be confirmed. Please retry.";
          closing = false;
          dialog.querySelector("[data-back]").focus();
          if (resume) refreshTimer = setTimeout(resume,250);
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
    this.closeCallpay?.();
    const panel = this.querySelector(".payment-online-section");
    const online = this.querySelector('[value="online"]').checked;
    panel.hidden = panel.disabled = !online;
    this.querySelector('[role="status"]').hidden = true;
  }
}
customElements.define("storenest-payment-selection", StoreNestPaymentSelection);
