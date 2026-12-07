"use strict";

function parsePaystackJson(value) {
  const text = Buffer.isBuffer(value) ? value.toString("utf8") : String(value);
  return JSON.parse(text, (key, parsed, context) => {
    if ((key === "id" || key === "transaction_id") && typeof parsed === "number") {
      const source = context?.source;
      if (typeof source === "string" && /^\d+$/.test(source)) return source;
      if (Number.isSafeInteger(parsed) && parsed >= 0) return String(parsed);
      throw new TypeError("Paystack identifier cannot be represented without precision loss");
    }
    return parsed;
  });
}

module.exports = { parsePaystackJson };
