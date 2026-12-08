import { forwardPaymentRequest } from "./gateway.mjs";

Deno.serve((request: Request) => forwardPaymentRequest(request, Deno.env.get("PAYSTACK_PREVIEW_BYPASS")));
