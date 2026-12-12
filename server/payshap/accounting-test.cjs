"use strict";
// One bounded pass through the durable Step 6 handoff. A retry rediscovers only
// unbooked work. A receipt ID acknowledges custody, never distribution or payment.
module.exports=async function sweep(pool,{enabled=false}={}) {
  const config=pool.options||pool.connectionParameters;
  if(enabled!==true || process.env.NODE_ENV!=="test" || process.env.VERCEL ||
     config.user!=="ps_books_fixture" || config.database!=="payshap_synthetic" ||
     config.host!=="127.0.0.1") throw Error("Isolated ledger required");
  const {rows}=await pool.query("select payshap_test.unbooked() as id");
  const outcome={receipts:[],blocked:[],failed:[]};
  for(const {id} of rows) {
    try {
      const {rows:[{receipt}]}=await pool.query("select payshap_test.book($1) as receipt",[id]);
      if(receipt)outcome.receipts.push(receipt);
      else outcome.blocked.push(id);
    } catch(e) {
      outcome.failed.push({id,code:e.code||"disconnected"});
    }
  }
  return outcome;
};
