'use strict';
const {UUID,ApiError}=require('./storage.cjs');
const PRODUCTION_PROJECT='cypbjzbagezdelmemuhb';
const PAYMENT_TEST_PROJECT='dkslrhxristaoenngegx';
const PAYMENT_BRANCH='feat/paystack-card-payments';
const PRODUCTION_URL='https://'+PRODUCTION_PROJECT+'.supabase.co';
const PRODUCTION_KEY='sb_publishable_8W8zyYtggQMWoFlnxrzoVA_BUKjQ9va';
function resolveSupabaseConfig(env=process.env){
  let url,key;
  if(env.VERCEL_ENV==='production'){
    url=env.STORENEST_SUPABASE_URL||PRODUCTION_URL;
    key=env.STORENEST_SUPABASE_PUBLISHABLE_KEY||PRODUCTION_KEY;
  }else if(env.VERCEL_ENV==='preview'&&env.VERCEL_GIT_COMMIT_REF===PAYMENT_BRANCH){
    url=env.STORENEST_PAYMENT_SUPABASE_URL;
    key=env.STORENEST_PAYMENT_SUPABASE_PUBLISHABLE_KEY;
  }else{
    url=env.STORENEST_SUPABASE_URL;
    key=env.STORENEST_SUPABASE_PUBLISHABLE_KEY;
  }
  let parsed;
  try{parsed=new URL(url||'');}catch{throw new ApiError(503,'Supabase authentication is not configured for this deployment.');}
  const expected=env.VERCEL_ENV==='production'?PRODUCTION_PROJECT:
    env.VERCEL_ENV==='preview'&&env.VERCEL_GIT_COMMIT_REF===PAYMENT_BRANCH?PAYMENT_TEST_PROJECT:null;
  if(parsed.protocol!=='https:'||parsed.pathname!=='/'||parsed.search||parsed.hash||parsed.port
    ||(expected&&parsed.hostname!==expected+'.supabase.co')
    ||(!expected&&parsed.hostname===PRODUCTION_PROJECT+'.supabase.co'))
    throw new ApiError(503,'Supabase authentication is not configured for this deployment.');
  if(typeof key!=='string'||key.length<20||key.length>4096||key.startsWith('sb_secret_')
    ||!/^(?:sb_publishable_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9._-]+)$/.test(key))
    throw new ApiError(503,'Supabase authentication is not configured for this deployment.');
  return Object.freeze({base:parsed.origin,publicKey:key});
}
// Diagnostic only: accept the token in an HTTPS POST body because the preview
// proxy did not reliably forward authorization headers. Never log the body.
function sessionAuthorization(token){
  if(typeof token!=='string'||!token)throw new ApiError(401,'StoreNest session was not received.');
  if(token.length<20||token.length>16384||/[^A-Za-z0-9._~+\/=\-]/.test(token))
    throw new ApiError(401,'StoreNest session format is invalid.');
  return 'Bearer '+token;
}
async function verifyOwner(authorization,business,fetcher=fetch,env=process.env){
  if(typeof business!=='string'||!UUID.test(business))throw new ApiError(400,'Invalid business identifier.');
  if(typeof authorization!=='string'||!authorization.startsWith('Bearer '))throw new ApiError(401,'Sign in first.');
  const {base,publicKey}=resolveSupabaseConfig(env);
  authorization=sessionAuthorization(authorization.slice(7));
  const headers={apikey:publicKey,authorization};
  const opts={headers,redirect:'error',signal:AbortSignal.timeout(8000)};
  let userResponse;try{userResponse=await fetcher(base+'/auth/v1/user',opts);}catch{throw new ApiError(502,'Supabase session verification network request failed.');}
  if(userResponse.status===401||userResponse.status===403)throw new ApiError(401,'Invalid session.');
  if(!userResponse.ok)throw new ApiError(502,'Authentication service unavailable.');
  let user;try{user=await userResponse.json();}catch{throw new ApiError(502,'Supabase session verification returned invalid JSON.');}
  if(typeof user.id!=='string'||!UUID.test(user.id))throw new ApiError(401,'Invalid session.');
  const params=new URLSearchParams({select:'id,owner_id',id:'eq.'+business,owner_id:'eq.'+user.id,limit:'1'});
  let response;try{response=await fetcher(base+'/rest/v1/businesses?'+params,opts);}catch{throw new ApiError(502,'Supabase business ownership network request failed.');}
  if(!response.ok)throw new ApiError(response.status===401?401:response.status===403?403:502,'Business verification failed.');
  let rows;try{rows=await response.json();}catch{throw new ApiError(502,'Supabase ownership lookup returned invalid JSON.');}
  if(!Array.isArray(rows)||rows.length!==1||rows[0].id!==business||rows[0].owner_id!==user.id)throw new ApiError(403,'Business ownership required.');
  return user.id;
}
module.exports={verifyOwner,sessionAuthorization,resolveSupabaseConfig};

