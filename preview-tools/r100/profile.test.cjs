"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { build } = require("./build.cjs");

const html = fs.readFileSync(path.join(__dirname, "../../customer-account.html"), "utf8");
const source = fs.readFileSync(path.join(__dirname, "profile.js"), "utf8");
const env = { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feat/paystack-card-payments",
  PAYSTACK_TEST_MODE: "true", STORENEST_PAYMENT_SUPABASE_URL: "https://dkslrhxristaoenngegx.supabase.co" };
test("only the DEMO S payment Preview build includes the test interface", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "storenest-profile-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "customer-account.html");
  for (const override of [{VERCEL_ENV:"production"}, {VERCEL_GIT_COMMIT_REF:"main"},
    {PAYSTACK_TEST_MODE:"false"}, {STORENEST_PAYMENT_SUPABASE_URL:"https://other.supabase.co"}, {}]) {
    fs.writeFileSync(file, html);
    build({...env, ...override}, dir);
    const output = fs.readFileSync(file, "utf8");
    if (Object.keys(override).length) assert.equal(output, html);
    else assert.ok(output.includes(source));
  }
});

const orderId = "82b6cfa3-3fe8-4594-87d2-0294592bf249";
const customerId = "4de5653f-243d-4fe8-8ef7-d9b8f44388a6";
async function render(options = {}) {
  const nodes = [], posts = [], opened = [];
  const element = () => ({isConnected:true, append(...children){nodes.push(...children);},
    setAttribute(){}, addEventListener(event, handler){this.click=handler;}});
  const user = {id:options.userId ?? customerId};
  const order = {id:orderId, customer_user_id:user.id, subtotal:100, status:"new",
    payment_status:"failed", payment_method:"card", ...options.order};
  const status = {orderId, paymentMethod:"card", orderStatus:"new", paymentState:"payment_failed", ...options.status};
  const query = {select(){return this;}, eq(){return this;}, maybeSingle(){return {data:order};}};
  const storage = new Map();
  const context = {window:{open(...args){opened.push(args);return options.blocked ? null : {}; }}, user, currentUser:user, profile:{}, URL, $:element,
    document:{ getElementById(){}, createElement:element },
    navigator:{ locks:{request: async (_, fn) => fn()} },
    localStorage:{getItem:k=>storage.get(k), setItem:(k,v)=>storage.set(k,v)},
    customerAuth:{getSupabaseConfig:()=>({environment:"payment-preview",url:env.STORENEST_PAYMENT_SUPABASE_URL,...options.config})},
    accountClient:{auth:{getSession:()=>({data:{session:{user,access_token:"mock-only"}}})}, from:()=>query},
    fetch:async (url, req) => {
      if (url === "/api/paystack/status?orderId="+orderId) return {ok:true,json:async()=>status};
      assert.equal(url,"/api/paystack/initialize");
      posts.push(req);
      if (options.lost) throw Error("connection lost");
      return options.response ?? {status:201,json:async()=>({orderId,paymentState:"awaiting_authorization",
        reference:"mock", authorizationUrl:"https://checkout.paystack.com/mock"})};
    }};
  vm.runInNewContext(source,context);
  await new Promise(resolve=>setImmediate(resolve));
  return {button:nodes.find(n=>n.click), result:nodes.at(-1), posts, order, opened, nodes};
}
test("ineligible orders, identities, environments and active attempts have no button", async () => {
  for (const opts of [{order:{subtotal:99}}, {order:{customer_user_id:"other"}}, {order:{payment_status:"paid"}},
    {order:{status:"cancelled"}},{order:{payment_method:"cash"}},{userId:"other"},
    {config:{environment:"production"}},{status:{paymentState:"awaiting_authorization"}}]) {
    const view=await render(opts);
    assert.equal(view.button,undefined);
    assert.equal(view.posts.length,0);
  }
});
test("eligibility is rechecked at click time", async () => {
  const view=await render();
  view.order.status="cancelled";
  await view.button.click();
  assert.equal(view.posts.length,0);
});
test("one authenticated POST displays the result and never retries", async () => {
  for(const [options, message] of [[{},/201.*session created/],
    [{response:{status:503,json:async()=>({error:"payment_initialization_failed"})}},/503.*payment_initialization_failed.*unconfirmed/],
    [{lost:true},/Response unavailable.*unconfirmed/]]) {
    const view=await render(options);
    assert.equal(view.posts.length,0);
    await Promise.all([view.button.click(),view.button.click()]);
    await view.button.click();
    assert.equal(view.posts.length,1);
    const [post]=view.posts;
    assert.equal(post.method,"POST");
    assert.equal(post.redirect,"error");
    assert.equal(post.headers.Authorization,"Bearer mock-only");
    assert.deepEqual(JSON.parse(post.body),{orderId});
    assert.match(view.result.textContent,message);
    if(options.lost || options.response) assert.equal(view.opened.length,0);
    assert.doesNotMatch(view.result.textContent,/checkout\.paystack/);
  }
});

test("successful initialization opens only the returned checkout and preserves a direct fallback", async () => {
  for (const blocked of [false, true]) {
    const view = await render({blocked});
    await view.button.click();
    const url = "https://checkout.paystack.com/mock";
    assert.deepEqual(view.opened, [[url, "_blank", "noopener,noreferrer"]]);
    const link = view.nodes.find(node => node.href === url);
    assert.equal(link.rel, "noopener noreferrer");
    assert.equal(link.target, "_blank");
    assert.equal(view.posts.length, 1);
  }
});
