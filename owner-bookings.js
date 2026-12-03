/* Owner-only booking inbox: no payment or reservation is confirmed on customer submission. */
(function(){
"use strict";
const $=id=>document.getElementById(id);
let activeClient=null,activeBusiness=null,items=[],requests=[];
let bookingChannel=null,bookingChannelClient=null,bookingChannelBusinessId=null,refreshSequence=0,ownerBookingsHistoryMode=false;
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const labels={confirmed:"Confirmed",pending:"Pending",accepted:"Accepted",alternative_proposed:"Awaiting customer response",awaiting_payment:"Awaiting payment",cancelled:"Cancelled",declined:"Declined",completed:"Completed"};
const money=value=>"R"+Number(value||0).toFixed(2);
function fixedCatalogueAmount(item){
 if(!item)return null;
 if([item.booking_fee,item.booking_fee_min,item.booking_fee_max].some(value=>value!=null&&Number(value)>0))return null;
 const min=item.price_range_min,max=item.price_range_max;
 const amount=min==null&&max==null?item.price:min!=null&&max!=null&&Number(min)===Number(max)?min:null;
 const numeric=Number(amount);
 return amount!=null&&Number.isFinite(numeric)&&numeric>0&&numeric<10000000000
  &&Math.abs(numeric*100-Math.round(numeric*100))<0.000001?numeric:null;
}
function consultationPricingForm(row,item){
 const min=item?.price_range_min,max=item?.price_range_max;
 const fixed=min==null&&max==null?(Number(item?.price)>0?item.price:null):
  (min!=null&&max!=null&&Number(min)===Number(max)?min:null);
 const total=fixed??row.consultation_total_zar??"",deposit=row.consultation_deposit_zar??"";
 const saved=row.consultation_total_zar!=null;
 const balanceLabel="Balance after deposit payment";
 const form='<form class="consultation-pricing" data-consultation-pricing="'+esc(row.id)+'" data-version="'+esc(row.updated_at)+'">'+
  '<label>Total Service Price (ZAR)<input type="number" name="total" required min="0" max="9999999999.99" step="0.01" value="'+esc(total)+'"'+(fixed!=null?' readonly':'')+'></label>'+
  '<label>Agreed Deposit (ZAR)<input type="number" name="deposit" required min="0" step="0.01"'+(total!==""?' max="'+esc(total)+'"':'')+' value="'+esc(deposit)+'"></label>'+
  '<div>'+balanceLabel+': <output>'+consultationBalance(total,deposit)+'</output></div>'+
  '<button type="submit">Save pricing</button><small role="status"></small></form>';
 if(!saved)return form;
 return '<div class="booking-request-details"><div><small>Total Service Price</small><strong>'+money(row.consultation_total_zar)+'</strong></div>'+
  '<div><small>Agreed Deposit</small><strong>'+money(deposit)+'</strong></div><div><small>'+balanceLabel+'</small><strong>'+
  consultationBalance(row.consultation_total_zar,deposit)+'</strong></div></div><details><summary>Edit pricing</summary>'+form+'</details>';
}
function consultationBalance(total,deposit){
 if(total===""||deposit===""||Number(deposit)<0||Number(deposit)>Number(total))return "—";
 return money((Math.round(Number(total)*100)-Math.round(Number(deposit)*100))/100);
}
function updateBookingNavigationBadge(){
 const count=requests.filter(row=>["pending","accepted","alternative_proposed","awaiting_payment","confirmed"].includes(row.status)).length;
 document.querySelectorAll('[data-owner-nav-badge="bookings"]').forEach(badge=>{
  badge.textContent=count>99?"99+":String(count);badge.hidden=count===0;
 });
 document.querySelectorAll('.side-link[data-section="bookings"]').forEach(button=>{
  const label=count?"Bookings, "+count+" active booking"+(count===1?"":"s"):"Bookings";
  button.setAttribute("aria-label",label);button.title=label;
 });
}
function resetRealtime(){
 if(bookingChannel&&bookingChannelClient)bookingChannelClient.removeChannel(bookingChannel);
 bookingChannel=null;bookingChannelClient=null;bookingChannelBusinessId=null;
}
function ensureRealtime(client,businessId){
 const id=String(businessId||"");
 if(!id)return;
 if(bookingChannel&&bookingChannelClient===client&&bookingChannelBusinessId===id)return;
 resetRealtime();
 bookingChannelClient=client;bookingChannelBusinessId=id;
 bookingChannel=client.channel("owner-bookings-"+id)
  .on("postgres_changes",{event:"*",schema:"public",table:"service_booking_requests",filter:"business_id=eq."+id},payload=>{
   if(String(activeBusiness?.id||"")!==id||!activeClient)return;
   refresh(activeClient,activeBusiness,items).catch(error=>console.warn("Unable to refresh live booking requests",error));
   if(payload.new?.payment_received_zar!=null)window.dispatchEvent(new CustomEvent("storenest:owner-payments-reload",{detail:{businessId:id}}));
  })
  .subscribe(status=>{
   if(status==="SUBSCRIBED"){
    if(String(activeBusiness?.id||"")===id&&activeClient)refresh(activeClient,activeBusiness,items).catch(error=>console.warn("Unable to sync the booking inbox after reconnect",error));
   }else if(status==="CHANNEL_ERROR"||status==="TIMED_OUT")console.warn("StoreNest booking updates are temporarily unavailable:",status);
  });
}
function render(){
 updateBookingNavigationBadge();
 const list=$("ownerBookingsList"),empty=$("ownerBookingsEmpty"),summary=$("ownerBookingsSummary");
 const heading=$("ownerBookingsHeading"),description=$("ownerBookingsDescription"),historyButton=$("ownerBookingsHistory");
 list.replaceChildren();
 const historyRows=requests.filter(r=>["completed","declined","cancelled"].includes(r.status));
 const activeRows=requests.filter(r=>!["completed","declined","cancelled"].includes(r.status));
 const visibleRows=ownerBookingsHistoryMode?historyRows:activeRows;
 const pending=activeRows.filter(r=>r.status==="pending").length;
 if(heading)heading.textContent=ownerBookingsHistoryMode?"Booking history":"Bookings & enquiries";
 const localServiceBusiness=window.StoreNestCategoryId?.(activeBusiness?.category)==="local-services";
 if(description)description.textContent=ownerBookingsHistoryMode
  ?"Completed and declined booking requests are kept here for your records."
  :(localServiceBusiness?"Review preferred service dates, customer requirements and active service requests.":"Review event dates, customer requirements and active service booking requests.");
 if(historyButton){historyButton.textContent=ownerBookingsHistoryMode?"← Active bookings":"▤ History";historyButton.setAttribute("aria-pressed",String(ownerBookingsHistoryMode))}
 if(summary){
  summary.textContent=ownerBookingsHistoryMode
   ?visibleRows.length+" past booking"+(visibleRows.length===1?"":"s")
   :visibleRows.length+" active request"+(visibleRows.length===1?"":"s")+" · "+pending+" awaiting response";
  summary.hidden=!visibleRows.length;
 }
 if(empty){
  empty.hidden=visibleRows.length>0;
  const title=empty.querySelector("strong"),copy=empty.querySelector("p");
  if(title)title.textContent=ownerBookingsHistoryMode?"No booking history yet":"No active booking requests";
  if(copy)copy.textContent=ownerBookingsHistoryMode
   ?"Completed and declined booking requests will appear here."
   :"New customer booking requests will appear here. Finished requests are available in History.";
 }
 if($("statBookings"))$("statBookings").textContent=String(requests.length);
 if($("statBookingsHint"))$("statBookingsHint").textContent=pending?pending+" pending request"+(pending===1?"":"s"):"No pending requests";
 for(const r of visibleRows){
  const product=items.find(i=>i.id===r.item_id);
  const itemName=product?.name||"Service package";
  const fixedPrice=fixedCatalogueAmount(product);
  const pricing=[];
  if(product&&(window.StoreNestCategoryId?.(activeBusiness?.category)==="events-decor"||(localServiceBusiness&&product.item_type==="service"))){
   const min=product.price_range_min,max=product.price_range_max;
   if(min!=null&&max!=null&&Number(min)!==Number(max))pricing.push(money(min)+" – "+money(max));
   else{const single=min??max??(Number(product.price)>0?product.price:null);pricing.push(single==null?"Price on request":money(single))}
   const hasFeeRange=product.booking_fee_min!=null||product.booking_fee_max!=null;
   let feeMin=hasFeeRange?product.booking_fee_min??null:(product.booking_fee!=null&&Number(product.booking_fee)>0?product.booking_fee:null);
   const feeMax=hasFeeRange?product.booking_fee_max??null:null;
   if(feeMin!=null&&Number(feeMin)===0&&feeMax!=null&&Number(feeMax)>0&&product.booking_fee!=null&&Number(product.booking_fee)===0)feeMin=null;
   if(feeMin!=null&&feeMax!=null&&Number(feeMin)!==Number(feeMax))pricing.push("Booking fee: "+money(feeMin)+" – "+money(feeMax));
   else if(feeMin!=null||feeMax!=null)pricing.push("Booking fee: "+money(feeMin??feeMax));
  }
  const status=labels[r.status]||"Pending";
  const created=new Date(r.created_at);
  const submitted=Number.isNaN(created.getTime())?"":created.toLocaleDateString("en-ZA",{year:"numeric",month:"short",day:"numeric"});
  const card=document.createElement("article");
  card.className="booking-request-card";
  const contact=[];
  if(r.contact_phone){const tel=r.contact_phone.replace(/[^\d+]/g,"");contact.push('<a href="tel:'+esc(tel)+'">'+esc(r.contact_phone)+'</a>')}
  if(r.contact_email)contact.push('<a href="mailto:'+encodeURIComponent(r.contact_email)+'">'+esc(r.contact_email)+'</a>');
  const noteButton=r.status==="pending"&&r.customer_user_id?'<button type="button" data-booking-chat="'+esc(r.id)+'">Send back note</button>':"";
  const sharedFlow=r.appointment_time||r.is_consultation;
  const dateOffer=r.is_consultation?'<button type="button" data-appointment-action="offer" data-booking-id="'+esc(r.id)+'">Suggest another date</button>':"";
  const actions=sharedFlow&&r.status==="pending"
   ? '<button type="button" data-appointment-action="approve" data-booking-id="'+esc(r.id)+'">Approve</button>'+noteButton+dateOffer+'<button type="button" data-appointment-action="decline" data-booking-id="'+esc(r.id)+'">Decline</button>'
   :r.status==="pending"?
    '<button type="button" data-booking-id="'+esc(r.id)+'" data-booking-status="accepted">Accept request</button>'+noteButton+'<button type="button" data-booking-id="'+esc(r.id)+'" data-booking-status="declined">Decline</button>':
    r.status==="confirmed"&&sharedFlow?'<form data-verify-appointment="'+esc(r.id)+'" class="owner-order-pin-check"><label>Customer '+(r.is_consultation?"booking":"appointment")+' PIN<input name="pin" type="text" inputmode="numeric" required pattern="[0-9]{6}" maxlength="6" autocomplete="off" placeholder="6 digits"></label><button type="submit">Verify PIN &amp; Complete</button><small role="status"></small></form>':
    r.status==="accepted"?'<button type="button" data-booking-id="'+esc(r.id)+'" data-booking-status="completed">Mark service complete</button>':'';
  card.innerHTML=
   '<div class="booking-request-top"><div><div class="booking-request-title">'+esc(itemName)+'</div><div class="booking-request-meta">Requested by '+esc(r.customer_name)+' · '+esc(submitted)+'</div></div><span class="booking-request-status '+esc(r.status)+'">'+esc(status)+'</span></div>'+
   '<div class="booking-request-details">'+
   '<div><small>'+(r.appointment_time?(["awaiting_payment","confirmed"].includes(r.status)?"Agreed appointment":"Preferred appointment"):localServiceBusiness?"Preferred date":"Event date")+'</small><strong>'+esc(r.event_date)+(r.appointment_time?" at "+esc(r.appointment_time.slice(0,5))+" SAST":"")+'</strong></div>'+
   '<div><small>'+(r.appointment_time?"Appointment location":localServiceBusiness?"Service location":"Venue / location")+'</small><strong>'+esc(r.event_location)+'</strong></div>'+
   '<div><small>Customer</small><strong>'+esc(r.customer_name)+'</strong></div>'+
   '<div><small>Contact</small><strong>'+contact.join(" · ")+'</strong></div>'+
   (r.payment_method==="pay_at_appointment"?'<div><small>Payment method</small><strong>Pay at appointment</strong></div>':'')+
   (r.payment_received_at?'<div><small>Payment received</small><strong>'+esc(r.payment_received_zar==null?"Recorded":money(r.payment_received_zar))+'</strong></div>':'')+
   (pricing.length?'<div><small>Booking pricing</small><strong>'+esc(pricing.join(" · "))+'</strong></div>':'')+
   (r.guest_count?'<div><small>'+(localServiceBusiness?"Quantity":"Estimated guests")+'</small><strong>'+esc(r.guest_count)+'</strong></div>':'')+
   '</div>'+
   (r.is_consultation?consultationPricingForm(r,product):'')+
   (r.appointment_note?'<div class="booking-request-notes"><small>Business note</small><p>'+esc(r.appointment_note)+'</p></div>':"")+
   (r.notes?'<div class="booking-request-notes"><small>Selections &amp; requirements</small><p>'+esc(r.notes)+'</p></div>':'')+
   (r.appointment_time&&r.payment_method==="pay_at_appointment"&&["confirmed","completed"].includes(r.status)&&!r.payment_received_at?
    fixedPrice!=null
     ?'<form class="owner-order-pin-check" data-appointment-receipt="'+esc(r.id)+'" data-version="'+esc(r.updated_at)+'" data-amount="'+fixedPrice.toFixed(2)+'"><div><small>Amount received (ZAR)</small><strong>'+esc(money(fixedPrice))+'</strong></div><button type="submit">Confirm payment</button><small role="status"></small></form>'
     :'<div class="booking-request-notes"><small>Payment confirmation unavailable</small><p>This service needs one fixed catalogue price before payment can be confirmed. No amount can be entered manually.</p></div>'
    :'')+
   (actions?'<div class="booking-request-actions">'+actions+'</div>':'');
  list.append(card);
 }
}
async function refresh(client,business,products){
 const previousBusinessId=String(activeBusiness?.id||"");
 activeClient=client;activeBusiness=business;items=products||[];
 const businessId=String(business?.id||"");
 if(previousBusinessId&&previousBusinessId!==businessId){ownerBookingsHistoryMode=false;requests=[];render()}
 if(!businessId)throw Error("Select a business to view its booking requests.");
 ensureRealtime(client,businessId);
 const sequence=++refreshSequence;
 const {data,error}=await client.from("service_booking_requests").select("*").eq("business_id",businessId).order("created_at",{ascending:false});
 if(error)throw error;
 if(sequence!==refreshSequence||String(activeBusiness?.id||"")!==businessId)return {count:requests.length,pending:requests.filter(x=>x.status==="pending").length};
 requests=data||[];render();
 return {count:requests.length,pending:requests.filter(x=>x.status==="pending").length};
}
$("ownerBookingsList").addEventListener("input",event=>{
 const form=event.target.closest("[data-consultation-pricing]");
 if(!form)return;
 const {total,deposit}=form.elements;
 if(total.value==="")deposit.removeAttribute("max");else deposit.max=total.value;
 form.querySelector("output").textContent=form.checkValidity()?consultationBalance(total.value,deposit.value):"—";
});
$("ownerBookingsList").addEventListener("submit",async event=>{
 const form=event.target.closest("[data-consultation-pricing]");
 if(!form)return;
 event.preventDefault();
 const button=form.querySelector("button");
 if(button.disabled||!form.reportValidity())return;
 button.disabled=true;
 try{
  const {error}=await activeClient.rpc("save_consultation_pricing",{p_id:form.dataset.consultationPricing,p_version:form.dataset.version,
   p_total:form.elements.total.value,p_deposit:form.elements.deposit.value});
  if(error)throw error;
  await refresh(activeClient,activeBusiness,items);
 }catch(error){form.querySelector('[role="status"]').textContent=error.message||"Could not save pricing."}
 finally{button.disabled=false}
});
window.addEventListener("pagehide",resetRealtime);
$("ownerBookingsHistory").addEventListener("click",()=>{ownerBookingsHistoryMode=!ownerBookingsHistoryMode;render()});
$("ownerBookingsList").addEventListener("submit",async event=>{
 const form=event.target.closest("[data-appointment-receipt]");
 if(!form)return;
 event.preventDefault();
 const button=form.querySelector("button");
 if(button.disabled)return;
 const amount=form.dataset.amount;
 if(!confirm("Confirm that you received "+money(amount)+" for this appointment?"))return;
 button.disabled=true;
 try{
  const {error}=await activeClient.rpc("confirm_appointment_payment",{p_id:form.dataset.appointmentReceipt,p_amount:amount,p_version:form.dataset.version});
  if(error)throw error;
  await refresh(activeClient,activeBusiness,items);
 }catch(error){form.querySelector('[role="status"]').textContent=error.message||"Could not record payment."}
 finally{button.disabled=false}
});
$("ownerBookingsList").addEventListener("submit",async event=>{
 const form=event.target.closest("[data-verify-appointment]");
 if(!form)return;
 event.preventDefault();
 const button=form.querySelector("button"),message=form.querySelector('[role="status"]');
 if(button.disabled)return;
 const pin=form.elements.pin.value;
 button.disabled=true;form.elements.pin.value="";
 try{
  const {data,error}=await activeClient.rpc("verify_appointment_pin",{p_id:form.dataset.verifyAppointment,p_pin:pin});
  if(error)throw error;
  if(data==="completed"){await refresh(activeClient,activeBusiness,items);return}
  message.textContent=data==="locked"?"Too many attempts. Try again in 15 minutes.":"Incorrect PIN. Check the six digits with the customer.";
 }catch(error){message.textContent=error.message||"Could not verify the appointment PIN."}
 finally{button.disabled=false}
});
$("ownerBookingsList").addEventListener("click",async e=>{
 const note=e.target.closest("[data-booking-chat]");
 if(note){
  const row=requests.find(r=>r.id===note.dataset.bookingChat);
  if(!row?.customer_user_id||!activeBusiness)return;
  window.StoreNestPendingBookingChat={customerId:row.customer_user_id,businessId:activeBusiness.id,customerName:row.customer_name};
  const messages=document.querySelector('.side-link[data-section="messages"]');
  if(messages)messages.click();
  return;
 }
 const appointment=e.target.closest("[data-appointment-action]");
 if(appointment){
  const row=requests.find(r=>r.id===appointment.dataset.bookingId);
  if(row&&activeClient)window.StoreNestAppointmentResponse(activeClient,{id:row.id,date:row.event_date,time:row.appointment_time,version:row.updated_at},appointment.dataset.appointmentAction,()=>refresh(activeClient,activeBusiness,items),null);
  return;
 }
 const button=e.target.closest("[data-booking-id][data-booking-status]");
 if(!button||!activeClient||!activeBusiness)return;
 const row=requests.find(r=>r.id===button.dataset.bookingId),next=button.dataset.bookingStatus;
 if(!row||!["pending","accepted"].includes(row.status))return;
 const permitted=row.status==="pending"?["accepted","declined"]:["completed"];
 if(!permitted.includes(next))return;
 if(next==="declined"&&!confirm("Decline this booking request?"))return;
 button.disabled=true;
 try{
  const {data,error}=await activeClient.from("service_booking_requests")
    .update({status:next,updated_at:new Date().toISOString()})
    .eq("business_id",activeBusiness.id).eq("id",row.id).eq("status",row.status).eq("updated_at",row.updated_at).select("id");
  if(error)throw error;
  if(!data?.length)throw Error("This request may have changed. Refresh and try again.");
  await refresh(activeClient,activeBusiness,items);
 }catch(err){
  console.error("Unable to update booking request",err);
  alert("Could not update the booking request. Please try again.");
 }finally{button.disabled=false}
});
window.StoreNestOwnerBookings={refresh};
})();

(function loadListingApprovalStatusPanel(){
 const mount=()=>{
  if(!document.getElementById("storenest-owner-listing-approvals-style")){
   const link=document.createElement("link");link.id="storenest-owner-listing-approvals-style";link.rel="stylesheet";link.href="/listing-approval-owner.css";document.head.append(link);
  }
  if(!document.getElementById("storenest-owner-listing-approvals-script")){
   const script=document.createElement("script");script.id="storenest-owner-listing-approvals-script";script.src="/listing-approval-owner.js";script.async=false;document.head.append(script);
  }
 };
 if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",mount,{once:true});else mount();
})();

