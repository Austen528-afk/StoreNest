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
  const view=window.StoreNestFacebookPages;
  const badge=el("fbStatus"),note=el("facebookOAuthMessage");
  function resetConnection(){
    view.clear();
    el("fbBusiness").textContent="";
    badge.textContent="Checking";
    badge.dataset.tone="";
    note.textContent="Checking saved Facebook authorization…";
  }
  async function savedConnection(run){
    resetConnection();
    el("fbBusiness").textContent=currentBusiness.name;
    const read=async name=>{
      const {data,error}=await client.rpc(name,{p_business_id:id});
      if(error||data?.length!==1||typeof data[0]?.is_authorized!=="boolean")throw Error();
      return data[0];
    };
    try{
      const [account,page]=await Promise.all([read("facebook_oauth_connection_status"),read("facebook_page_selection_status")]);
      if(run!==epoch)return;
      if(account.is_authorized!==page.is_authorized)throw Error();
      if(!account.is_authorized){
        badge.textContent="Not connected";
        note.textContent="No saved Facebook authorization for this business.";
        return;
      }
      const when=new Date(account.authorized_at);
      if(!account.authorized_at||!Number.isFinite(when.getTime()))throw Error();
      badge.textContent="Connection saved";
      badge.dataset.tone="ok";
      note.textContent="Authorized "+when.toLocaleString()+". Live Facebook profile and permissions are not checked here.";
      el("fbPages").hidden=false;
      if(page.selected_page_id && page.selected_page_name){
        view.person(el("fbSelected"),{name:page.selected_page_name},"Page ID · "+page.selected_page_id);
        el("facebookPageMessage").textContent=page.selected_page_id==="1420850784453881" ?
          "Saved StoreNest Page" : "Different Page saved. The pilot remains locked.";
      }else el("facebookPageMessage").textContent="No Page selected.";
    }catch{
      if(run!==epoch)return;
      badge.textContent="Status unavailable";
      note.textContent="Could not verify both saved records. Refresh status to try again.";
    }
  }
  function clear(message){
    resetConnection();
    epoch++;
    currentUser=currentBusiness=null;
    picker.replaceChildren();
    panel.hidden=logout.hidden=el("ownerWorkspace").hidden=true;
    el("businessTitle").textContent="";
    el("signIn").hidden=false;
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
      el("signIn").hidden=true;
      el("businessTitle").textContent=row.name;
      panel.hidden=logout.hidden=el("ownerWorkspace").hidden=false;
      status.textContent=row.name+" · Owner access · Read only";
      void savedConnection(run);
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
    if(login||ending||form.querySelector("[type=submit]").disabled)return;
    login=true;epoch++;
    const button=form.querySelector("[type=submit]");
    button.disabled=true;
    button.textContent=status.textContent="Signing in…";
    try{
      const {error}=await client.auth.signInWithPassword({email:el("loginEmail").value.trim(),password:el("loginPassword").value});
      el("loginPassword").value="";
      if(error)throw error;
      login=false;
      button.textContent=status.textContent="Opening DINOS…";
      await verify();
    }catch(error){
      const message=(error.code==="invalid_credentials"||error.message==="Invalid login credentials") ? "The email and password did not match. Please try again."
        : error.status===429 ? "Too many attempts. Wait a few minutes before trying again."
        : (error.code==="email_not_confirmed"||error.message==="Email not confirmed") ? "Confirm your email address before signing in."
        : "StoreNest could not reach the sign-in service. Please try again.";
      clear(message);
    }finally{
      el("loginPassword").value="";
      login=false;
      button.disabled=false;
      button.textContent="Log in";
    }
  });
  el("facebookRefresh").onclick=verify;
  logout.onclick=()=>end("Signed out.");
  window.addEventListener("pageshow",e=>{if(e.persisted)verify()});
  window.addEventListener("pagehide",()=>clear("Checking session…"));
  document.addEventListener("visibilitychange",()=>{if(!document.hidden && currentUser)verify()});
  verify();
})();
