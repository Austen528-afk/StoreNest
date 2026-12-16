"use strict";

// DINOS Live Mode capture transport only. Used after the existing database
// atomically verifies PIN consumption and claims the capture. No public route.
const { assertLiveConfiguration } = require("./live-configuration.cjs");

function createDinosLiveCaptureProvider({ env=process.env, fetchImpl=globalThis.fetch }={}) {
  assertLiveConfiguration(env);
  if (env.STORENEST_LIVE_PILOT_ENABLED !== "true") throw new Error("DINOS pilot disabled");
  if (typeof fetchImpl !== "function") throw new TypeError("Fetch unavailable");

  return Object.freeze({
    async capturePreauthorization({ reference, amountCents }={}) {
      if (typeof reference !== "string" || !/^sn-pre-[A-Za-z0-9.=-]{16,64}$/.test(reference) ||
          ![1000,2000].includes(amountCents)) {
        throw new Error("Capture outside permitted DINOS pilot amounts or reference");
      }

      const controller=new AbortController();
      const timeout=setTimeout(()=>controller.abort(),12000);
      try {
        const response=await fetchImpl("https://api.paystack.co/preauthorization/capture",{
          method:"POST",redirect:"error",signal:controller.signal,
          headers:{
            Authorization:"Bearer "+env.PAYSTACK_LIVE_SECRET_KEY,
            "Content-Type":"application/json",Accept:"application/json"
          },
          body:JSON.stringify({reference,amount:amountCents,currency:"ZAR"})
        });
        if (!response?.ok) throw new Error("Paystack capture response failed; reconcile before retry");
        const body=await response.text();
        if (Buffer.byteLength(body)>65536) throw new Error("Paystack capture response too large");
        let parsed;
        try {parsed=JSON.parse(body);} catch {throw new Error("Invalid Paystack capture response");}
        if (parsed?.status!==true || parsed?.data?.reference!==reference ||
            Number(parsed.data.amount ?? parsed.data.captured_amount)!==amountCents ||
            parsed.data.currency!=="ZAR" ||
            !["ongoing","captured","success","failed","capture_failed"].includes(parsed.data.status)) {
          throw new Error("Unverified Paystack capture response; reconcile before retry");
        }
        return parsed;
      } catch(error) {
        if (error?.name==="AbortError") throw new Error("Paystack capture timed out; reconcile before retry");
        throw error;
      } finally {clearTimeout(timeout);}
    }
  });
}

module.exports={createDinosLiveCaptureProvider};
