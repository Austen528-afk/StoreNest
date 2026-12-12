"use strict";
// Require positive local test intent. An empty hosted flag still signals a host.
module.exports=function isolated(env=process.env){
  return env.NODE_ENV==="test" && !Object.keys(env).some(k=>
    /^(VERCEL|AWS_LAMBDA_|K_SERVICE|NETLIFY|RENDER|SUPABASE|DATABASE_URL|POSTGRES|PG(?!_BIN$)|RECEIVER_URL|SIGNING_KEY|PAYSHAP(?!_PREVIEW$))/i.test(k));
};
