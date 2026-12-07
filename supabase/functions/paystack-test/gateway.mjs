const origin = "https://storenest-git-feat-paystack-card-bba2ad-emmanuelmatome528-3754.vercel.app";
const maxBody = 1024 * 1024;

function reply(status, message) {
  return new Response(message, { status, headers: {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  } });
}

async function boundedBody(stream) {
  const reader = stream?.getReader();
  const chunks = [];
  let length = 0;
  while (reader) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > maxBody) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

export async function forwardPaymentRequest(req, secret, send = fetch) {
  const url = new URL(req.url);
  // Supabase strips /functions/v1 before dispatching to the named function.
  const callback = url.pathname === "/paystack-test/callback";
  if (!callback && url.pathname !== "/paystack-test/webhook") return reply(404, "Unknown route");
  if (req.method !== (callback ? "GET" : "POST")) return reply(405, "Method not allowed");
  const target = new URL(callback ? "/api/paystack/callback" : "/api/paystack/webhook", origin);
  for (const [key, value] of url.searchParams) {
    if (!callback || !["reference", "trxref"].includes(key) || target.searchParams.has(key)
        || !/^[A-Za-z0-9.=-]{8,100}$/.test(value)) return reply(400, "Invalid parameters");
    target.searchParams.set(key, value);
  }
  if (target.searchParams.has("reference") && target.searchParams.has("trxref")
      && target.searchParams.get("reference") !== target.searchParams.get("trxref")) return reply(400, "Conflicting references");
  if (!secret) return reply(503, "Gateway configuration pending");
  const headers = new Headers({ accept: "application/json", "x-vercel-protection-bypass": secret });
  try {
    let body;
    if (!callback) {
      if (req.headers.get("content-encoding") && req.headers.get("content-encoding") !== "identity") return reply(415, "Unsupported encoding");
      if (Number(req.headers.get("content-length")) > maxBody) return reply(413, "Body too large");
      body = await boundedBody(req.body);
      if (!body) return reply(413, "Body too large");
      headers.set("content-type", "application/json");
      for (const name of ["paystack-signature", "x-paystack-signature"]) {
        const signature = req.headers.get(name);
        if (signature) headers.set(name, signature);
      }
    }
    const response = await send(target, { method: req.method, headers, body, redirect: "manual", signal: AbortSignal.timeout(15000) });
    if (response.status >= 300 && response.status < 400) return reply(502, "Payment handler unavailable");
    if (!response.headers.get("content-type")?.toLowerCase().includes("application/json")) return reply(502, "Payment handler unavailable");
    const result = await response.json();
    if (callback && response.status === 200 && typeof result.orderId === "string" && (result.reference === undefined || result.reference === (target.searchParams.get("reference") || target.searchParams.get("trxref")))
        && typeof result.paymentState === "string") return reply(200, "Returned to StoreNest. Check your order in StoreNest for its current payment status.");
    if (!callback && response.status === 200 && result.received === true) return reply(200, "Received");
    // Return fixed messages only. Upstream headers, bodies and cookies stay private.
    if (!callback && response.status === 401 && result.error === "invalid_webhook_signature") return reply(401, "invalid_webhook_signature");
    if (callback && response.status === 400 && result.error === "invalid_payment_reference") return reply(400, "invalid_payment_reference");
    if ([400, 404, 409, 413, 422].includes(response.status)) return reply(response.status, "Payment request rejected");
    return reply(502, "Payment handler unavailable");
  } catch {
    return reply(502, "Payment handler unavailable");
  }
}
