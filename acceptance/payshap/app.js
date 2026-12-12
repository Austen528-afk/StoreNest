"use strict";
const $ = (id) => document.getElementById(id);
const picker = document.querySelector("storenest-payment-selection");
picker.querySelector("[value=online]").checked = true;
picker.refresh();
picker.querySelector(".payment-payshap-button small").textContent =
  "Test an incoming payment";
picker.openPayShapDemo = () => run("open");
const titles = {
  pending: "Awaiting payment",
  detected: "Transaction detected",
  verifying: "Verifying payment",
  verified: "Payment verified",
  review: "Payment requires review",
  failed: "Payment requires review",
  cancelled: "Payment cancelled",
  expired: "Payment expired",
  unavailable: "Verification temporarily unavailable",
};
const details = {
  pending: "Waiting for a signed test transaction.",
  detected: "The receiver authenticated a transaction.",
  verifying:
    "The detector found the transaction. Checking the order, amount and reference.",
  verified: "Synthetic receipt only. The order is not financially paid.",
  cancelled: "Reset to create a fresh reference.",
  expired: "This reference has expired. Reset to try again.",
  unavailable: "No new result. Retrying automatically.",
  review: "No exact match. No payment confirmed.",
  failed: "The incoming transaction failed. No payment confirmed.",
};
const reasons = {
  under: "R58.99 received · Underpayment",
  over: "R59.01 received · Overpayment",
  reference: "Incorrect reference",
};
let current,
  busy = false,
  version = 0;
function render(p) {
  current = p;
  $("amount").textContent = "R" + (p.cents / 100).toFixed(2);
  $("ref").textContent = p.reference;
  $("expires").textContent =
    "Expires at " +
    new Date(p.expires).toLocaleTimeString("en-GB", {
      timeZone: "Africa/Johannesburg",
    }) +
    " SAST";
  $("status").className = p.state;
  $("state").textContent = titles[p.state];
  $("detail").textContent = p.delayed
    ? "Delayed transaction scheduled. Keep this page open."
    : p.state === "review" && reasons[p.choice]
      ? reasons[p.choice] + ". No payment confirmed."
      : details[p.state];
  $("trace").textContent =
    "Deliveries " + p.deliveries + "  ·  Confirmations " + Number(p.confirmed);
  $("proof").textContent = p.acknowledged
    ? "Accounting acknowledged funds in suspense."
    : p.sent
      ? "Handoff sent to test accounting."
      : p.booked
        ? "Receipt recorded in suspense."
        : "Awaiting suspense receipt.";
  $("cancel").disabled = p.state !== "pending";
  for (const btn of document.querySelectorAll("[data-op]"))
    btn.disabled = !!p.choice || p.state !== "pending";
}
async function run(op) {
  if (busy && op) return;
  if (!op && (busy || $("payment").hidden)) return;
  const n = ++version;
  if (op) busy = true;
  try {
    const res = await fetch(
      op ? "/action" : "/status",
      op
        ? {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-storenest": "acceptance",
            },
            body: JSON.stringify(
              op === "open" || op === "logout"
                ? { op }
                : { op, id: current.id },
            ),
          }
        : {},
    );
    if (res.status === 401 || (op === "logout" && res.ok))
      return location.reload();
    if (!res.ok) throw Error();
    const p = await res.json();
    if (n !== version) return;
    $("error").textContent = "";
    if (op === "open") {
      $("basket").hidden = true;
      $("payment").hidden = false;
    }
    if (op === "open" || op === "reset") $("copy").textContent = "Copy";
    render(p);
  } catch {
    if (n !== version) return;
    if (current) render({ ...current, state: "unavailable", delayed: false });
    $("error").textContent =
      "Request unavailable. Check the connection and try again.";
  } finally {
    if (op) busy = false;
  }
}
$("back").onclick = () => {
  $("payment").hidden = true;
  $("basket").hidden = false;
};
$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(current.reference);
    $("copy").textContent = "Copied";
  } catch {
    $("copy").textContent = "Copy manually";
  }
};
for (const btn of document.querySelectorAll("[data-op],#cancel,#reset,#logout"))
  btn.onclick = () => run(btn.dataset.op || btn.id);
setInterval(() => run(), 400);
