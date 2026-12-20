"use strict";

const { createHmac, timingSafeEqual } = require("node:crypto");
const { TextDecoder } = require("node:util");

const statuses = new Set(["Successful", "Incomplete", "Pending", "Error"]);

function requireValid(condition) {
  if (!condition) throw new Error("Invalid Ozow notification");
}

// Ozow One API, thin transaction.complete subscription. Pass the unparsed
// request bytes, lower-case Node headers and a server-held webhook secret.
// https://hub.ozow.com/integration-methods/apis/money-in/verify-a-webhook/
function verifyOzowNotification({ rawBody, headers, secret } = {}) {
  requireValid(Buffer.isBuffer(rawBody) && rawBody.length > 0 && rawBody.length <= 65536);
  const id = headers?.["svix-id"];
  const timestamp = headers?.["svix-timestamp"];
  const signatures = headers?.["svix-signature"];
  requireValid(typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id));
  requireValid(typeof timestamp === "string" && /^[1-9]\d{0,11}$/.test(timestamp));
  requireValid(Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) <= 300);
  requireValid(typeof signatures === "string" && signatures.length <= 4096);

  requireValid(typeof secret === "string" && secret.startsWith("whsec_"));
  const encoded = secret.slice(6);
  const key = Buffer.from(encoded, "base64");
  requireValid(key.length >= 16 && key.toString("base64") === encoded);
  const digest = createHmac("sha256", key)
    .update(id + "." + timestamp + ".")
    .update(rawBody)
    .digest("base64");
  const expected = Buffer.from("v1," + digest);
  requireValid(signatures.split(" ").some(entry => {
    const candidate = Buffer.from(entry);
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  }));

  let event;
  try {
    event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody));
  } catch {
    throw new Error("Invalid Ozow notification");
  }
  requireValid(event?.type === "transaction.complete");
  const data = event.data;
  requireValid(typeof data?.id === "string" &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(data.id));
  requireValid(statuses.has(data.status));
  requireValid(typeof event.timestamp === "string" && Number.isFinite(Date.parse(event.timestamp)));

  // Delivery retries share this ID. Deduplicate durably before processing.
  // Even Successful is only a transaction signal, never proof of bank credit.
  return Object.freeze({
    deliveryId: id,
    transactionId: data.id.toLowerCase(),
    providerStatus: data.status,
    occurredAt: event.timestamp
  });
}

module.exports = { verifyOzowNotification };
