// Only the signed-in DINOS owner may mount the two existing Facebook panels.
const FASHION_SIZE_GROUP_ID="fashion-size";
const isPrivateR2Uri=url=>String(url).startsWith("r2:");
let currentUser=null,currentBusiness=null;
(()=>{
  const id="ffb63b63-ecd0-4c34-8136-50af201c1f68";
  const el=name=>document.getElementById(name);
  const form=el("loginForm"),logout=el("logoutButton"),picker=el("businessSelect");
  const panel=el("socialMediaPlatformsDashboard"),status=el("authStatus");
  const client=supabase.createClient(STORE_AUTH.url,STORE_AUTH.publishableKey,{
    auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:false,storageKey:"sn-owner-pilot"}
  });
  let epoch=0,login=false,ending=false,bound=false;
  function clear(message){
    epoch++;
    currentUser=currentBusiness=null;
    picker.replaceChildren();
    panel.hidden=logout.hidden=true;
    for(const dialog of panel.querySelectorAll("dialog[open]"))dialog.close();
    window.dispatchEvent(new Event("storenest:business-selection-ready"));
    form.hidden=false;
    status.textContent=message;
  }
  async function end(message){
    ending=true;
    clear(message);
    form.hidden=true;
    try{
      const {error}=await client.auth.signOut({scope:"local"});
      if(error)throw error;
    }catch{
      localStorage.removeItem("sn-owner-pilot");
      location.replace("/business-owner.html");
    }finally{ending=false;form.hidden=false;status.textContent=message}
  }
  async function verify(){
    if(ending||login)return;
    const run=++epoch;
    try{
      const {data:{session}}=await client.auth.getSession();
      if(run!==epoch)return;
      if(!session)return clear("DINOS · Sign in with your StoreNest owner account.");
      const {data:{user},error}=await client.auth.getUser();
      if(run!==epoch)return;
      if(error||!user||user.id!==session.user.id)throw Error();
      const result=await client.from("businesses").select("id,owner_id,name,slug,is_published")
        .eq("id",id).eq("owner_id",user.id).single();
      const latest=(await client.auth.getSession()).data.session;
      if(run!==epoch)return;
      if(latest?.access_token!==session.access_token)return verify();
      const row=result.data;
      if(result.error||row?.id!==id||row.owner_id!==user.id||row.slug!=="dinos")throw Error();
      currentUser=user;currentBusiness=row;
      picker.replaceChildren(new Option(row.name,row.id,true,true));
      form.hidden=true;
      panel.hidden=logout.hidden=false;
      status.textContent=row.name+" · Owner access · Read only";
      if(bound)window.dispatchEvent(new Event("storenest:business-selection-ready"));
      else {
        bound=true;
        window.dispatchEvent(new CustomEvent("storenest:business-client-ready",{detail:{client}}));
      }
    }catch{
      if(run===epoch)await end("Could not verify DINOS owner access. Please sign in again.");
    }
  }
  client.auth.onAuthStateChange((event,session)=>{
    if(event==="SIGNED_OUT"){clear("Signed out.");return}
    if(login||ending||!["SIGNED_IN","TOKEN_REFRESHED"].includes(event))return;
    if(currentUser && session?.user.id!==currentUser.id)clear("Checking account…");
    setTimeout(verify,0);
  });
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    if(login||ending)return;
    login=true;epoch++;
    const button=form.querySelector("[type=submit]");
    button.disabled=true;
    try{
      const {error}=await client.auth.signInWithPassword({email:el("loginEmail").value.trim(),password:el("loginPassword").value});
      if(error)throw error;
    }catch{clear("Unable to sign in. Check your email and password.");return}
    finally{el("loginPassword").value="";login=false;button.disabled=false}
    await verify();
  });
  logout.onclick=()=>end("Signed out.");
  window.addEventListener("pageshow",e=>{if(e.persisted)verify()});
  window.addEventListener("pagehide",()=>clear("Checking session…"));
  document.addEventListener("visibilitychange",()=>{if(!document.hidden && currentUser)verify()});
  verify();
})();
