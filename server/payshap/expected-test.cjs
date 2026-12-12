"use strict";
// Internal fixture adapter, never mounted as an HTTP endpoint. The host binds the
// authenticated principal to an opaque server-side session, never to a form field.
module.exports = function expectedPayments(pool, resolveSession) {
  return async function operation(session, action, data) {
    if (!require("./environment-test.cjs")() ||
        pool.options.host!=="127.0.0.1" || pool.options.database!=="payshap_synthetic" ||
        pool.options.user!=="ps_fixture") throw Error("fixture only");
    const owner = resolveSession(session);
    const create = action === "create";
    const fields = create ? "order,request,version" : "id";
    if (!owner || !["create","read","cancel"].includes(action) ||
        !data || Object.keys(data).sort().join(",") !== fields ||
        Object.values(data).some(v => typeof v !== "string")) throw Error("invalid request");
    const client = await pool.connect();
    try {
      await client.query("begin");
      const {rows:[env]} = await client.query(
        "select current_database() as db, current_setting('listen_addresses') as listen");
      if (env.db !== "payshap_synthetic" || env.listen !== "127.0.0.1") throw Error("fixture only");
      await client.query("set local role ps_backend");
      await client.query("select set_config('request.jwt.claim.sub',$1,true)",[owner]);
      const {rows:[row]} = create
        ? await client.query("select payshap_test.open_attempt($1,$2,$3) as payment",
            [data.order,data.version,data.request])
        : await client.query("select payshap_test.inspect_attempt($1,$2) as payment",
            [data.id,action==="cancel"]);
      await client.query("commit");
      return row.payment;
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally { client.release(); }
  };
};
