const test=require("node:test");
const assert=require("node:assert/strict");
const {isOpen,savedSchedule,valid,badge}=require("../shop-status.js");
const hours={open:"08:00",close:"17:00",days:[1,2,3,4,5],zone:"Africa/Johannesburg"};
test("manual modes and SAST working days at exact opening and closing",()=>{
 for(const [instant,expected] of [["2026-12-02T05:59Z",false],["2026-12-02T06:00Z",true],["2026-12-02T14:59Z",true],["2026-12-02T15:00Z",false],["2026-12-06T09:00Z",false]]){
  const date=new Date(instant);
  assert.equal(isOpen("hours",hours,date),expected);
  assert.equal(isOpen("open",hours,date),true);
  assert.equal(isOpen("closed",hours,date),false);
 }
});
test("overnight shift ends on the next day; business time zone controls daylight saving",()=>{
 const s={open:"22:00",close:"02:00",days:[6],zone:"Africa/Johannesburg"};
 assert.equal(isOpen("hours",s,new Date("2026-12-05T22:30Z")),true);
 assert.equal(isOpen("hours",s,new Date("2026-12-06T00:00Z")),false);
 const ny={...hours,zone:"America/New_York"};
 assert.equal(isOpen("hours",ny,new Date("2026-07-01T12:00Z")),true);
 assert.equal(isOpen("hours",ny,new Date("2026-12-02T12:00Z")),false);
});
test("recognizes existing summaries without modifying them",()=>{
 const b={operating_hours:{summary:"08:00 - 17 : 00 "}};
 assert.equal(savedSchedule(b).open,"08:00");assert.equal(savedSchedule(b).close,"17:00");assert.equal(b.operating_hours.summary,"08:00 - 17 : 00 ");
 assert.deepEqual(savedSchedule({operating_hours:{summary:"Mon–Sat, 08:00–17:00"}}).days,[1,2,3,4,5,6]);
 assert.equal(savedSchedule({operating_hours:{summary:"By arrangement"}}),null);
 assert.equal(valid({...hours,zone:"invalid/zone"}),false);
 assert.match(badge({shop_status_mode:"closed"}),/>CLOSED</);
});
