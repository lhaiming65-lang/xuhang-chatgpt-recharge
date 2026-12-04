import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../public/site.js", import.meta.url), "utf8");
const start = source.indexOf("function orderIsTerminal(");
const end = source.indexOf("function voucherCode(", start);
assert(start >= 0 && end > start, "Customer polling functions must be available for lifecycle tests");
const polling = source.slice(start, end);
const processing = { id: "synthetic-order", status: "processing", deliveryStatus: "processing" };
const completed = { ...processing, status: "completed", deliveryStatus: "completed" };

function fixture() {
  let serial = 0;
  let active = true;
  const timers = new Map();
  const calls = [];
  const renders = [];
  const attributes = new Map();
  const document = { hidden: false };
  const context = vm.createContext({
    document, AbortController,
    setTimeout(fn, ms) {
      const id = ++serial;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    // Leave aborted requests resolvable to exercise stale response protection.
    post(path, payload, signal) {
      return new Promise((resolve, reject) => calls.push({ path, payload, signal, resolve, reject }));
    },
  });
  vm.runInContext(polling, context);
  const errorNode = { textContent: "" };
  const noticeNode = { textContent: "" };
  const watcher = context.createOrderWatcher({
    isActive: () => active,
    render: order => renders.push(order),
    errorNode, noticeNode,
    button: {
      setAttribute: (key, value) => attributes.set(key, value),
      removeAttribute: key => attributes.delete(key),
    },
  });
  return {
    watcher, timers, calls, renders, errorNode, noticeNode, document, attributes,
    setActive(value) { active = value; },
    tick() {
      assert.equal(timers.size, 1, "Only one poll may be scheduled per view");
      const [id, { fn, ms }] = timers.entries().next().value;
      assert.equal(ms, 5000);
      timers.delete(id);
      return fn();
    },
  };
}

test("Customer polling avoids overlap and DOM replacement, retries failures, and stops on completion", async () => {
  const f = fixture();
  f.watcher.start("SYNTHETIC-CARD", processing);
  assert.equal(f.renders.length, 1);
  let pending = f.tick();
  assert.equal(f.calls[0].path, "/api/orders/lookup");
  assert.equal(f.watcher.refresh(), pending);
  assert.equal(f.calls.length, 1);
  f.calls[0].resolve({ order: processing });
  await pending;
  assert.equal(f.renders.length, 1, "Unchanged data must not replace the current card");

  for (const deliveryStatus of ["verifying", "verification_failed"]) {
    pending = f.tick();
    f.calls.at(-1).resolve({ order: { ...processing, deliveryStatus } });
    await pending;
    assert.equal(f.timers.size, 1, "Unverified delivery must continue polling");
  }
  pending = f.tick();
  f.calls.at(-1).reject(new TypeError("offline"));
  await pending;
  assert.match(f.errorNode.textContent, /自动重试/);
  pending = f.tick();
  f.calls.at(-1).resolve({ order: completed });
  await pending;
  assert.equal(f.timers.size, 0);
  assert.equal(f.errorNode.textContent, "");
  assert.match(f.noticeNode.textContent, /已停止/);

  // A terminal order remains manually queryable without restarting automatic polling.
  pending = f.watcher.refresh();
  f.calls.at(-1).reject(new TypeError("offline"));
  await pending;
  assert.match(f.errorNode.textContent, /点击查询按钮重试/);
  assert.doesNotMatch(f.errorNode.textContent, /自动重试/);
  assert.equal(f.timers.size, 0);
  pending = f.watcher.refresh();
  f.calls.at(-1).resolve({ order: completed });
  await pending;
  assert.equal(f.timers.size, 0);
  assert.equal(f.errorNode.textContent, "");
});

test("Changing the queried card cancels the old request and ignores its late response", async () => {
  const f = fixture();
  f.watcher.start("OLD-CARD");
  const stale = f.watcher.refresh();
  assert.equal(f.calls.length, 1);
  f.watcher.start("NEW-CARD");
  const latest = f.watcher.refresh();
  assert(f.calls[0].signal.aborted);
  assert.equal(f.calls[1].payload.code, "NEW-CARD");
  f.calls[0].resolve({ order: completed });
  await stale;
  assert.equal(f.renders.length, 0);
  f.calls[1].resolve({ order: processing });
  await latest;
  assert.equal(f.renders.length, 1);
  assert.equal(f.timers.size, 1);
});

test("Hidden and closed customer views stop requests; a visible view resumes immediately", async () => {
  const f = fixture();
  f.watcher.start("SYNTHETIC-CARD");
  const hidden = f.watcher.refresh();
  f.document.hidden = true;
  f.watcher.pause();
  assert(f.calls[0].signal.aborted);
  f.calls[0].resolve({ order: completed });
  await hidden;
  assert.equal(f.renders.length, 0);
  assert.equal(f.timers.size, 0);
  f.watcher.resume();
  assert.equal(f.calls.length, 1, "Hidden views must not resume requests");

  f.document.hidden = false;
  f.watcher.resume();
  assert.equal(f.calls.length, 2);
  const visible = f.watcher.refresh();
  f.calls[1].resolve({ order: processing });
  await visible;
  const closing = f.tick();
  f.setActive(false);
  f.watcher.stop();
  assert(f.calls[2].signal.aborted);
  f.calls[2].resolve({ order: completed });
  await closing;
  assert.equal(f.renders.length, 1);
  assert.equal(f.timers.size, 0);
  assert.equal(f.attributes.has("aria-busy"), false);
  assert.equal(f.watcher.code, "");
  f.watcher.resume();
  assert.equal(f.calls.length, 3, "Closed views must remain stopped");
});
