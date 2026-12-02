/* Shop availability is informational. All transaction controls use their existing rules. */
(function(root){
"use strict";
const days=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
const zone="Africa/Johannesburg";
const time=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
const clocks=new Map();
function clock(timeZone){
 if(!clocks.has(timeZone))clocks.set(timeZone,new Intl.DateTimeFormat("en-GB",{timeZone,weekday:"short",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}));
 return clocks.get(timeZone);
}
function valid(s){
 if(!s||!time.test(s.open)||!time.test(s.close)||s.open===s.close||!Array.isArray(s.days)||!s.days.length||!s.days.every(d=>Number.isInteger(d)&&d>=0&&d<=6)||typeof s.zone!=="string"||!s.zone)return false;
 try{clock(s.zone);return true}catch{return false}
}
function savedSchedule(b){
 if(valid(b?.shop_schedule))return b.shop_schedule;
 // Older profiles store a summary. Recognize daily time ranges and weekday ranges;
 // owners can configure structured times for other descriptions.
 const match=String(b?.operating_hours?.summary||"").trim().match(/^(?:(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s*[-–—]\s*(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s*,?\s*)?(\d{1,2})\s*:\s*(\d{2})\s*[-–—]\s*(\d{1,2})\s*:\s*(\d{2})$/i);
 if(!match)return null;
 const workingDays=[];
 const first=match[1]?days.findIndex(d=>d.toLowerCase()===match[1].toLowerCase()):0;
 const last=match[2]?days.findIndex(d=>d.toLowerCase()===match[2].toLowerCase()):6;
 for(let d=first;;d=(d+1)%7){workingDays.push(d);if(d===last)break}
 const s={open:match[3].padStart(2,"0")+":"+match[4],close:match[5].padStart(2,"0")+":"+match[6],days:workingDays,zone};
 return valid(s)?s:null;
}
function isOpen(mode,s,now=new Date()){
 if(mode!=="hours")return mode==="open";
 if(!valid(s))return false;
 const parts=Object.fromEntries(clock(s.zone).formatToParts(now).map(p=>[p.type,p.value]));
 const day=days.indexOf(parts.weekday),local=parts.hour+":"+parts.minute;
 if(s.open<s.close)return s.days.includes(day)&&local>=s.open&&local<s.close;
 return (s.days.includes(day)&&local>=s.open)||(s.days.includes((day+6)%7)&&local<s.close);
}
function badge(b){
 if(!b?.shop_status_mode)return "";
 if(b.shop_status_mode==="available_for_bookings")return '<small class="shop-status-badge" data-status="available_for_bookings">AVAILABLE FOR BOOKINGS</small>';
 const auto=b.shop_status_mode==="hours"&&valid(b.shop_schedule);
 const attr=auto?' data-shop-hours="'+encodeURIComponent(JSON.stringify(b.shop_schedule))+'"':"";
 const status=isOpen(b.shop_status_mode,b.shop_schedule)?"open":"closed";
 return '<small class="shop-status-badge" data-status="'+status+'"'+attr+'>'+status.toUpperCase()+'</small>';
}
function refresh(){
 for(const el of document.querySelectorAll("[data-shop-hours]")){
  const label=isOpen("hours",JSON.parse(decodeURIComponent(el.dataset.shopHours)))?"OPEN":"CLOSED";
  if(el.textContent!==label){el.textContent=label;el.dataset.status=label.toLowerCase()}
 }
}
if(root.document){
 const tick=()=>{refresh();setTimeout(tick,60000-Date.now()%60000)};
 setTimeout(tick,60000-Date.now()%60000);
 document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh()});
}
const api={days,zone,valid,savedSchedule,isOpen,badge};
root.StoreNestShopStatus=api;
if(typeof module!=="undefined")module.exports=api;
})(typeof window==="undefined"?globalThis:window);
