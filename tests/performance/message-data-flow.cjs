"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require(process.env.STORENEST_PLAYWRIGHT_MODULE || "playwright");

const [phase2Root, phase3Root] = process.argv.slice(2).map(value => path.resolve(value));
if (!phase2Root || !phase3Root) {
  throw new Error("Usage: node message-data-flow.cjs <phase2-tree> <phase3-tree>");
}

const RUNS = Math.max(1, Number(process.env.STORENEST_MESSAGE_FLOW_RUNS) || 5);
const REQUEST_DELAY_MS = Math.max(0, Number(process.env.STORENEST_MESSAGE_FLOW_DELAY_MS) || 225);

async function waitForQuiet(page, quietMs = 120, timeoutMs = 10000) {
  const start = Date.now();
  let lastCount = -1;
  let quietStart = Date.now();
  while (Date.now() - start < timeoutMs) {
    const state = await page.evaluate(() => ({
      count: window.__calls.length,
      pending: window.__calls.some(call => !call.done)
    }));
    if (state.count !== lastCount || state.pending) {
      lastCount = state.count;
      quietStart = Date.now();
    } else if (Date.now() - quietStart >= quietMs) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error("Synthetic StoreNest reads did not settle before the timeout.");
}

async function runSample(browser, root) {
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.setContent(`<!doctype html><html><body>
    <select id="businessSelect"><option value="synthetic-business" selected>Test business</option></select>
    <span class="side-link" data-owner-nav-badge="messages"></span>
    <section id="messagesSection" data-section-view="messages" hidden>
      <div id="ownerMessageCentre"></div>
    </section>
  </body></html>`);
  await page.evaluate(delayMs => {
    window.__calls = [];
    const wait = () => new Promise(resolve => setTimeout(resolve, delayMs));
    const record = (type, name) => {
      const call = { type, name, startedAt: performance.now(), done: false };
      window.__calls.push(call);
      return wait().then(() => {
        call.done = true;
        call.finishedAt = performance.now();
      });
    };
    const user = { id: "synthetic-owner", user_metadata: {} };
    window.StoreNestBusinessClient = {
      auth: {
        async getUser() {
          await record("auth", "getUser");
          return { data: { user }, error: null };
        },
        onAuthStateChange() {
          return { data: { subscription: { unsubscribe() {} } } };
        }
      },
      async rpc(name) {
        await record("rpc", name);
        return { data: [], error: null };
      },
      from(table) {
        const query = {
          select() { return query; },
          eq() { return query; },
          async maybeSingle() {
            await record("read", table);
            return {
              data: table === "businesses"
                ? { id: "synthetic-business", name: "Test business", slug: "test-business", logo_url: "" }
                : null,
              error: null
            };
          }
        };
        return query;
      },
      channel() {
        const channel = { on() { return channel; }, subscribe() { return channel; } };
        return channel;
      },
      removeChannel() {}
    };
  }, REQUEST_DELAY_MS);
  await page.addScriptTag({ path: path.join(root, "messaging-centre.js") });
  await waitForQuiet(page);

  // Mirrors the dashboard's selected-business-ready event after auth setup.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("storenest:owner-business-ready", {
    detail: { businessId: "synthetic-business" }
  })));
  await waitForQuiet(page);

  const startup = await page.evaluate(() => window.__calls.map(call => ({ type: call.type, name: call.name })));
  const opening = await page.evaluate(() => {
    const startIndex = window.__calls.length;
    window.__messageOpenStartedAt = performance.now();
    document.getElementById("messagesSection").hidden = false;
    window.dispatchEvent(new CustomEvent("storenest:owner-messages-open"));
    return startIndex;
  });
  try {
    await page.waitForFunction(startIndex => {
      const calls = window.__calls.slice(startIndex);
      const hasBusiness = calls.some(call => call.type === "read" && call.name === "businesses" && call.done);
      const hasInbox = calls.some(call => call.type === "rpc" && call.name === "get_my_message_inbox" && call.done);
      const hasContacts = calls.some(call => call.type === "rpc" && call.name === "get_my_message_contacts" && call.done);
      return hasBusiness && hasInbox && hasContacts && calls.every(call => call.done);
    }, opening, { timeout: 10000 });
  } catch (error) {
    const debug = await page.evaluate(startIndex => ({
      calls: window.__calls.slice(startIndex),
      allCalls: window.__calls,
      ownerShellPresent: Boolean(document.querySelector(".sn-message-app")),
      selectedBusiness: document.getElementById("businessSelect")?.value || null,
      messagesVisible: !document.getElementById("messagesSection")?.hidden
    }), opening);
    throw new Error("Owner message flow did not settle: " + JSON.stringify({ message: error.message, pageErrors, debug }));
  }
  const result = await page.evaluate(startIndex => {
    const all = window.__calls;
    const openCalls = all.slice(startIndex);
    const counts = calls => calls.reduce((out, call) => {
      const key = call.type === "read" ? "GET " + call.name : call.type === "rpc" ? "RPC " + call.name : call.type;
      out[key] = (out[key] || 0) + 1;
      return out;
    }, {});
    return {
      open: counts(openCalls),
      readyMs: Math.round(performance.now() - window.__messageOpenStartedAt),
      listRendered: Boolean(document.querySelector(".sn-message-list .sn-message-empty-list"))
        || Boolean(document.querySelector(".sn-message-list [role='listitem']")),
      total: counts(all)
    };
  }, opening);
  assert.equal(result.listRendered, true, "the conversation list should render after mocked reads complete");
  await page.close();
  return {
    startup: startup.reduce((out, call) => {
      const key = call.type === "read" ? "GET " + call.name : call.type === "rpc" ? "RPC " + call.name : call.type;
      out[key] = (out[key] || 0) + 1;
      return out;
    }, {}),
    ...result
  };
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function runVersion(browser, root) {
  const samples = [];
  for (let i = 0; i < RUNS; i++) samples.push(await runSample(browser, root));
  const aggregate = field => samples.reduce((sum, sample) => sum + Object.values(sample[field]).reduce((a, b) => a + b, 0), 0) / samples.length;
  const openReadyMs = median(samples.map(sample => sample.readyMs));
  const summedCounts = field => samples.reduce((out, sample) => {
    for (const [key, value] of Object.entries(sample[field])) out[key] = (out[key] || 0) + value;
    return out;
  }, {});
  return {
    runs: RUNS,
    simulatedReadDelayMs: REQUEST_DELAY_MS,
    medianMessageOpenReadyMs: openReadyMs,
    averageStartupRequestCount: Number(aggregate("startup").toFixed(2)),
    averageRequestsOnOpen: Number(aggregate("open").toFixed(2)),
    requestCountsAcrossRuns: summedCounts("total")
  };
}

async function runOwnerAccountSwitchIsolation(browser, root) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setContent(`<!doctype html><html><body>
    <select id="businessSelect"><option value="synthetic-business" selected>Test business</option></select>
    <section id="messagesSection" data-section-view="messages" hidden>
      <div id="ownerMessageCentre"></div>
    </section>
  </body></html>`);
  await page.evaluate(() => {
    window.__activeOwnerId = "owner-a";
    window.__deferOwnerReads = false;
    window.__ownerReadCalls = [];
    window.StoreNestBusinessClient = {
      auth: {
        async getUser() { return { data: { user: { id: window.__activeOwnerId } }, error: null }; },
        onAuthStateChange(callback) {
          window.__ownerAuthChange = callback;
          return { data: { subscription: { unsubscribe() {} } } };
        }
      },
      async rpc(name) {
        const userId = window.__activeOwnerId;
        const defer = window.__deferOwnerReads && userId === "owner-a";
        window.__ownerReadCalls.push({ name, userId, defer });
        if (defer) await new Promise(resolve => setTimeout(resolve, 300));
        if (name === "get_my_message_inbox") {
          return { data: [{
            conversation_id: "conversation-" + userId,
            business_id: "synthetic-business",
            partner_user_id: "customer-" + userId,
            partner_role: "customer",
            partner_display_name: "Private " + userId,
            last_message_preview: "Message for " + userId,
            unread_count: 1
          }], error: null };
        }
        if (name === "get_my_message_contacts") {
          return { data: [{
            contact_user_id: "contact-" + userId,
            contact_role: "customer",
            contact_display_name: "Contact " + userId,
            business_id: "synthetic-business",
            business_name: "Test business"
          }], error: null };
        }
        return { data: [], error: null };
      },
      from(table) {
        const query = {
          select() { return query; },
          eq() { return query; },
          async maybeSingle() {
            return { data: table === "businesses" ? { id: "synthetic-business", name: "Test business", slug: "test-business", logo_url: "" } : null, error: null };
          }
        };
        return query;
      },
      channel() {
        const channel = { on() { return channel; }, subscribe() { return channel; } };
        return channel;
      },
      removeChannel() { return Promise.resolve("ok"); }
    };
  });
  try {
    await page.addScriptTag({ path: path.join(root, "messaging-centre.js") });
    await page.waitForFunction(() => typeof window.__ownerAuthChange === "function", null, { timeout: 5000 });
    await page.evaluate(() => {
      window.__deferOwnerReads = true;
      document.getElementById("messagesSection").hidden = false;
      window.dispatchEvent(new CustomEvent("storenest:owner-messages-open"));
    });
    await page.waitForFunction(() => {
      const calls = window.__ownerReadCalls.filter(call => call.defer);
      return calls.some(call => call.name === "get_my_message_inbox")
        && calls.some(call => call.name === "get_my_message_contacts");
    }, null, { timeout: 5000 });
    await page.evaluate(() => {
      window.__activeOwnerId = "owner-b";
      window.__ownerAuthChange("SIGNED_OUT", null);
      window.__ownerAuthChange("SIGNED_IN", { user: { id: "owner-b" } });
    });
    await page.waitForFunction(() => {
      const inbox = document.querySelector("#ownerMessageCentre .sn-message-list")?.textContent || "";
      const contacts = document.querySelector("#ownerMessageCentre .sn-message-contact-results")?.textContent || "";
      return inbox.includes("Private owner-b") && contacts.includes("Contact owner-b");
    }, null, { timeout: 5000 });
    await page.waitForTimeout(350);
    const visible = await page.evaluate(() => ({
      inbox: document.querySelector("#ownerMessageCentre .sn-message-list")?.textContent || "",
      contacts: document.querySelector("#ownerMessageCentre .sn-message-contact-results")?.textContent || ""
    }));
    assert.match(visible.inbox, /Private owner-b/);
    assert.match(visible.contacts, /Contact owner-b/);
    assert.doesNotMatch(visible.inbox, /owner-a/);
    assert.doesNotMatch(visible.contacts, /owner-a/);
    assert.deepEqual(errors, []);
    return { passed: true, delayedPreviousOwnerDataDiscarded: true, testData: "synthetic only" };
  } finally {
    await page.close();
  }
}

async function runCustomerAccountSwitchIsolation(browser, root) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setContent("<!doctype html><html><body></body></html>");
  await page.evaluate(() => {
    window.__activeCustomerId = "customer-a";
    window.__deferCustomerReads = false;
    window.__customerReadCalls = [];
    window.__customerChannels = [];
    const client = {
      auth: {
        async getUser() { return { data: { user: { id: window.__activeCustomerId } }, error: null }; },
        async getSession() { return { data: { session: { user: { id: window.__activeCustomerId } } }, error: null }; },
        onAuthStateChange(callback) {
          window.__customerAuthChange = callback;
          return { data: { subscription: { unsubscribe() {} } } };
        }
      },
      async rpc(name) {
        const userId = window.__activeCustomerId;
        const defer = window.__deferCustomerReads && userId === "customer-a";
        window.__customerReadCalls.push({ name, userId, defer });
        if (defer) await new Promise(resolve => setTimeout(resolve, 300));
        if (name === "get_my_message_inbox") {
          return { data: [{
            conversation_id: "conversation-" + userId,
            partner_user_id: "owner-" + userId,
            partner_role: "business_owner",
            partner_display_name: "Private " + userId,
            last_message_preview: "Message for " + userId,
            unread_count: 1
          }], error: null };
        }
        return { data: [], error: null };
      },
      from() {
        const query = {
          select() { return query; },
          eq() { return query; },
          is() { return query; },
          neq() { return query; },
          order() { return query; },
          limit() { return query; },
          maybeSingle() { return Promise.resolve({ data: null, error: null }); },
          then(resolve, reject) { return Promise.resolve({ count: 0, error: null }).then(resolve, reject); }
        };
        return query;
      },
      channel(name) {
        window.__customerChannels.push(name);
        const channel = { on() { return channel; }, subscribe() { return channel; } };
        return channel;
      },
      removeChannel() { return Promise.resolve("ok"); }
    };
    window.StoreNestCustomerAuth = { async getClient() { return client; } };
  });
  try {
    await page.addScriptTag({ path: path.join(root, "messaging-centre.js") });
    await page.waitForFunction(() => typeof window.__customerAuthChange === "function"
      && window.__customerChannels.includes("storenest-customer-messages-customer-a"), null, { timeout: 5000 });
    await page.evaluate(() => {
      window.__deferCustomerReads = true;
      window.dispatchEvent(new CustomEvent("storenest:open-chat-centre"));
    });
    await page.waitForFunction(() => window.__customerReadCalls.some(call => call.name === "get_my_message_inbox" && call.userId === "customer-a" && call.defer), null, { timeout: 5000 });
    await page.evaluate(() => {
      const thread = document.querySelector("#storenestChatCentre .sn-message-thread");
      const body = document.querySelector("#storenestChatCentre .sn-message-thread-scroll");
      thread.hidden = false;
      body.textContent = "PRIVATE customer-a thread message";
      document.querySelector("#storenestChatCentre .sn-message-app").classList.add("is-thread-open");
      window.__activeCustomerId = "customer-b";
      window.__customerAuthChange("SIGNED_IN", { user: { id: "customer-b" } });
    });
    await page.waitForFunction(() => {
      const inbox = document.querySelector("#storenestChatCentre .sn-message-list")?.textContent || "";
      const thread = document.querySelector("#storenestChatCentre .sn-message-thread");
      return inbox.includes("Private customer-b") && thread?.hidden;
    }, null, { timeout: 5000 });
    await page.waitForTimeout(350);
    const visible = await page.evaluate(() => ({
      inbox: document.querySelector("#storenestChatCentre .sn-message-list")?.textContent || "",
      threadHidden: document.querySelector("#storenestChatCentre .sn-message-thread")?.hidden,
      thread: document.querySelector("#storenestChatCentre .sn-message-thread-scroll")?.textContent || ""
    }));
    assert.match(visible.inbox, /Private customer-b/);
    assert.doesNotMatch(visible.inbox, /customer-a/);
    assert.equal(visible.threadHidden, true);
    assert.doesNotMatch(visible.thread, /customer-a/);
    assert.deepEqual(errors, []);
    return { passed: true, previousCustomerThreadCleared: true, delayedPreviousCustomerInboxDiscarded: true, testData: "synthetic only" };
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined
  });
  try {
    const phase2 = await runVersion(browser, phase2Root);
    const phase3 = await runVersion(browser, phase3Root);
    const ownerAccountSwitch = await runOwnerAccountSwitchIsolation(browser, phase3Root);
    const customerAccountSwitch = await runCustomerAccountSwitchIsolation(browser, phase3Root);
    const accountSwitchIsolation = {
      passed: ownerAccountSwitch.passed && customerAccountSwitch.passed,
      owner: ownerAccountSwitch,
      customer: customerAccountSwitch
    };
    const report = {
      benchmark: "owner messaging data flow with synthetic read-only Supabase client",
      simulatedReadDelayMs: REQUEST_DELAY_MS,
      phase2,
      phase3,
      accountSwitchIsolation,
      requestReductionPercent: Number(((1 - phase3.averageRequestsOnOpen / phase2.averageRequestsOnOpen) * 100).toFixed(1)),
      messageOpenImprovementPercent: Number(((1 - phase3.medianMessageOpenReadyMs / phase2.medianMessageOpenReadyMs) * 100).toFixed(1))
    };
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    const output = process.env.STORENEST_MESSAGE_FLOW_OUTPUT;
    if (output) require("node:fs").writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
    const markdown = process.env.STORENEST_MESSAGE_FLOW_REPORT;
    if (markdown) {
      const text = [
        "# StoreNest owner messaging data-flow comparison",
        "",
        `- Runs per version: ${RUNS}`,
        `- Simulated read delay: ${REQUEST_DELAY_MS} ms per mocked database read/RPC (controlled comparison, not field latency)`,
        `- Phase 2 message-open reads: ${phase2.averageRequestsOnOpen.toFixed(2)} average/request flow`,
        `- Phase 3 message-open reads: ${phase3.averageRequestsOnOpen.toFixed(2)} average/request flow`,
        `- Phase 2 median message-open ready: ${phase2.medianMessageOpenReadyMs} ms`,
        `- Phase 3 median message-open ready: ${phase3.medianMessageOpenReadyMs} ms`,
        `- Request reduction on open: ${report.requestReductionPercent}%`,
        `- Synthetic message-open time change: ${report.messageOpenImprovementPercent}%`,
        `- Delayed previous-account messages discarded and old customer thread cleared: ${accountSwitchIsolation.passed ? "yes" : "no"} (synthetic owner/customer browser tests)`,
        "",
        "The browser used a fake read-only client with synthetic owner and conversation data. This validates request flow and UI rendering without contacting Supabase or touching private accounts."
      ].join("\n") + "\n";
      require("node:fs").writeFileSync(markdown, text);
    }
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
