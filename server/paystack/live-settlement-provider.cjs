"use strict";

// Read-only Paystack Live Mode settlement evidence. No capture, release,
// settlement initiation, or public route is exposed here.
const { assertLiveConfiguration } = require("./live-configuration.cjs");

function createDinosLiveSettlementProvider({env=process.env,fetchImpl=globalThis.fetch}={}) {
  assertLiveConfiguration(env);
  if (env.STORENEST_LIVE_PILOT_ENABLED!=="true") throw new Error("DINOS pilot disabled");
  if (typeof fetchImpl!=="function") throw new TypeError("Fetch unavailable");

  async function get(path) {
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),12000);
    try {
      const response=await fetchImpl("https://api.paystack.co"+path,{
        method:"GET",redirect:"error",signal:controller.signal,
        headers:{Authorization:"Bearer "+env.PAYSTACK_LIVE_SECRET_KEY,Accept:"application/json"}
      });
      if (!response?.ok) throw new Error("Paystack settlement evidence request failed");
      const raw=await response.text();
      if (Buffer.byteLength(raw)>65536) throw new Error("Paystack settlement evidence too large");
      let parsed;
      try {parsed=JSON.parse(raw);}catch{throw new Error("Unreadable Paystack settlement evidence");}
      if (parsed?.status!==true) throw new Error("Paystack settlement evidence unavailable");
      return parsed;
    }finally{clearTimeout(timeout);}
  }
  function pageParams(page,perPage) {
    if (!Number.isSafeInteger(page)||page<1||
        !Number.isSafeInteger(perPage)||perPage<1||perPage>100) {
      throw new TypeError("Invalid settlement pagination");
    }
  }
  return Object.freeze({
    verifyTransaction:({idOrReference})=>{
      if (typeof idOrReference!=="string"|| !/^[A-Za-z0-9._=-]{8,100}$/.test(idOrReference)) {
        throw new TypeError("Invalid transaction reference");
      }
      return get("/transaction/verify/"+encodeURIComponent(idOrReference));
    },
    fetchSubaccount:({subaccountCode})=>{
      if (subaccountCode!==env.STORENEST_LIVE_PILOT_SUBACCOUNT_CODE ||
          !/^ACCT_[A-Za-z0-9]+$/.test(subaccountCode)) {
        throw new Error("Only the DINOS subaccount may be verified");
      }
      return get("/subaccount/"+encodeURIComponent(subaccountCode));
    },
    listSettlements:({page=1,perPage=100,from,to,subaccountId,status}={})=>{
      pageParams(page,perPage);
      if (status!=="success"||!["none",String(env.STORENEST_LIVE_PILOT_SUBACCOUNT_ID)].includes(subaccountId)) {
        throw new Error("Settlement query outside DINOS pilot");
      }
      if (typeof from!=="string"||typeof to!=="string"||!Number.isFinite(Date.parse(from))||
          !Number.isFinite(Date.parse(to))||Date.parse(to)<Date.parse(from)) {
        throw new TypeError("Settlement date range invalid");
      }
      const query=new URLSearchParams({page:String(page),perPage:String(perPage),
        from,to,subaccount:subaccountId,status});
      return get("/settlement?"+query);
    },
    listSettlementTransactions:({settlementId,page=1,perPage=100}={})=>{
      pageParams(page,perPage);
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(settlementId??""))) {
        throw new TypeError("Invalid settlement identifier");
      }
      return get("/settlement/"+encodeURIComponent(settlementId)+
        "/transactions?page="+page+"&perPage="+perPage);
    }
  });
}
module.exports={createDinosLiveSettlementProvider};
