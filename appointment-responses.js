/* Both sides review the same SAST slot before sending a versioned response. */
window.StoreNestAppointmentResponse = function(client, request, action, refresh, offerButton){
 const editing=action==="edit";
 const titles={edit:"Edit booking",approve:request.time?"Approve appointment":"Approve booking",offer:request.time?"Send back note":"Suggest another date",decline:request.time?"Decline appointment":"Decline booking",accept:"Accept alternative",counter:request.time?"Suggest another time":"Suggest another date",cancel:request.time?"Cancel appointment":"Cancel booking"};
 const proposes=editing||action==="offer"||action==="counter";
 const card=offerButton?.closest(".booking-request-card");
 const existing=card?.querySelector("[data-offer-form]");
 if(existing){
  if(!existing.querySelector('[type="submit"]').disabled){
   existing.remove();offerButton.setAttribute("aria-expanded","false");
  }
  return;
 }
 const dialog=document.createElement(card?"div":"dialog");
 if(card){
  dialog.dataset.offerForm=request.id;dialog.dataset.version=request.version;
  offerButton.setAttribute("aria-expanded","true");
 }else{
  dialog.style.cssText="width:min(24rem,92vw);padding:1.25rem;border-radius:12px;border:1px solid #899d92;color:CanvasText;background:Canvas";
  dialog.setAttribute("aria-labelledby","appointmentResponseTitle");
 }
 dialog.innerHTML='<form style="display:grid;gap:'+ (card?'.5rem;max-width:24rem;margin-top:.75rem':'.85rem')+'">'+(card?'':'<h3 id="appointmentResponseTitle"></h3><p data-current></p>')+
  (proposes?'<label>Suggested date <input required type="date" name="date"></label>':'')+
  (proposes&&request.time?'<label>Suggested time (SAST) <input required type="time" name="time"></label>':'')+
  (editing?'<label>Booking requirements <textarea name="requirements" maxlength="1500"></textarea></label>':'')+
  (action==="offer"?'<label>Message (optional) <textarea name="note" maxlength="500"></textarea></label>':'')+
  '<p role="alert" hidden></p><div><button type="button">Back</button> <button type="submit"></button></div></form>';
 (card||document.body).append(dialog);
 const form=dialog.querySelector("form"),send=form.querySelector('[type="submit"]'),back=form.querySelector('[type="button"]'),error=form.querySelector('[role="alert"]');
 send.textContent=editing?"Save changes":card?"Send note":titles[action];
 if(!card){
  dialog.querySelector("h3").textContent=titles[action];
  dialog.querySelector("[data-current]").textContent="Current proposal: "+request.date+(request.time?" at "+request.time.slice(0,5)+" SAST":"")+
   (editing&&request.status==="awaiting_payment"?". Saving changes sends this booking back to the business for approval.":"");
 }
 if(proposes){form.elements.date.value=request.date;if(request.time)form.elements.time.value=request.time.slice(0,5)}
 if(editing)form.elements.requirements.value=request.notes||"";
 function close(){
  if(!card){dialog.close();return}
  const trigger=dialog.closest(".booking-request-card")?.querySelector('[data-appointment-action="offer"]');
  dialog.remove();trigger?.setAttribute("aria-expanded","false");trigger?.focus();
 }
 back.onclick=close;
 dialog.oncancel=e=>{if(send.disabled)e.preventDefault()};
 dialog.onclose=()=>dialog.remove();
 form.onsubmit=async e=>{
  e.preventDefault();if(send.disabled)return;
  const params={p_booking_id:request.id,p_version:request.version,p_action:action,p_token:request.token||null};
  if(proposes){params.p_date=form.elements.date.value;params.p_time=form.elements.time?.value||null}
  if(action==="offer")params.p_note=form.elements.note.value.trim();
  send.disabled=back.disabled=true;
  try{
   const result=editing
    ?await client.rpc("edit_pending_appointment",{p_booking_id:request.id,p_version:request.version,p_date:params.p_date,p_time:params.p_time,p_notes:form.elements.requirements.value})
    :await client.rpc("respond_appointment",params);
   const failure=result.error;
   if(failure)throw failure;
   close();await refresh();
  }catch(failure){
   error.textContent=failure?.message||"Could not send the response. Refresh and try again.";error.hidden=false;
   await refresh();
  }finally{send.disabled=back.disabled=false}
 };
 if(card)form.elements.date.focus();else dialog.showModal();
};
