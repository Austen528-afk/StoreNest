"use strict";
const { quoteCardSettlement } = require("./card-settlement-quote.cjs");
function runTests(quote) {
  const assert=(condition,label)=>{if(!condition)throw new Error(label)};
  const order=(subtotalCents,outstandingCents=0,businessId="A",subaccount="ACCT_testA")=>({subtotalCents,outstandingCents,businessId,subaccount});
  const a=quote([order(10000)]);
  assert(a.customerTotalCents===10402 && a.processingFeeCents===402 && a.commissionCents===500 && a.businessPayoutCents===9500,"R100");
  const b=quote([order(20000,500)]);
  assert(b.commissionCents===1000 && b.recoveredCents===500 && b.businessPayoutCents===18500,"debt recovery");
  const c=quote([order(10000),order(20000,500,"B","ACCT_testB")]);
  assert(c.subtotalCents===30000 && c.commissionCents===1500 && c.recoveredCents===500 && c.businessPayoutCents===28000 && c.allocations[0].payoutCents===9500,"multi-store");
  const d=quote([order(1000,2000)]);
  assert(d.businessPayoutCents===0 && d.recoveredCents===950 && d.allocations[0].remainingOutstandingCents===1050,"recovery cap");
  const e=quote([order(10)]);
  assert(e.commissionCents===1,"half-cent rounding");
  for(const bad of [[],[order(-1)],[order(100, -1)],[order(100),order(200)],[order(100,0,"B","bad")],[order(1.2)]]) {
    let threw=false;try{quote(bad)}catch(_){threw=true}assert(threw,"invalid input");
  }
  for(let n=1;n<=10000;n++) {
    const q=quote([order(n)]);
    assert(q.customerTotalCents===q.processingFeeCents+q.commissionCents+q.businessPayoutCents,"balance "+n);
    assert(q.processingFeeCents===Math.round(q.customerTotalCents*0.029)+100,"fee "+n);
  }
  return "5 example checks, 6 invalid-input cases, and 10,000 cent-value balance and fee checks passed";
}
console.log(runTests(quoteCardSettlement));
