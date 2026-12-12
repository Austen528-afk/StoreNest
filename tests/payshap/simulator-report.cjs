"use strict";
// Convert simulator JSON on stdin to a per-scenario CSV. Test data only.
const fs=require("node:fs");
const report=JSON.parse(fs.readFileSync(0,"utf8"));
if (report.provider!=="StoreNest synthetic provider" || !report.passed) throw Error("Expected passing synthetic run");
const csv=values=>console.log(values.map(value=>{
  const field=Array.isArray(value)?value.join(" | "):String(value??"");
  if (/^[=+@-]/.test(field)) throw Error("Unsafe CSV value");
  return '"'+field.replaceAll('"','""')+'"';
}).join(","));
csv(["Scenario","Order ID","Transaction IDs","Event IDs","Expected HTTP or outcome","Actual HTTP or outcome",
  "Stored events","Unique receipts","Receipt IDs","Expected payment before","Expected payment after",
  "Order before","Order after","Result","Expected cents","Delivered cents","Expected reference",
  "Delivered reference","Provider status","Currency","Direction","Database"]);
for(const r of report.scenarios){
  const list=key=>[...new Set((r.delivered||[]).map(e=>e[key]??"(absent)"))];
  csv([r.scenario,r.order,r.transactionIds,r.eventIds,r.expected,r.actual,r.stored,r.uniqueReceipts,
    r.receipts,r.before?.expected,r.after?.expected,r.before?.order,r.after?.order,r.pass?"PASS":"FAIL",
    r.expectedCents,list("amountCents"),r.reference,list("reference"),list("status"),list("currency"),
    list("direction"),report.database]);
}
