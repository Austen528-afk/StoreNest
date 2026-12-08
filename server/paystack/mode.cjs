"use strict";

// Deployment and payment activation are separate. Missing or invalid settings fail closed.
// "live" is a reserved configuration state, not a supported transaction path.
const { assertTestOnlyEnvironment } = require("./client.cjs");
const { assertIsolatedSupabaseEnvironment } = require("./repository.cjs");

const MODES=Object.freeze(["disabled","test","live"]);

function resolvePaymentMode(env=process.env) {
  const value=env.PAYSTACK_PAYMENT_MODE;
  if(value===undefined||value===null||value==="")return "disabled";
  return MODES.includes(value)?value:"disabled";
}

function getPaymentAccess(env=process.env) {
  const mode=resolvePaymentMode(env);
  // Fail closed in production, including if an operator sets "test" or "live".
  // Live Mode cannot operate until its separately reviewed production architecture exists.
  if(mode!=="test"||env.VERCEL_ENV==="production")
    return Object.freeze({mode,allowed:false});
  try {
    assertIsolatedSupabaseEnvironment(env);
    assertTestOnlyEnvironment(env);
    return Object.freeze({mode,allowed:true});
  }catch{
    // Never expose whether a secret was valid, nor log or retain its contents.
    return Object.freeze({mode,allowed:false});
  }
}

module.exports={MODES,resolvePaymentMode,getPaymentAccess};
