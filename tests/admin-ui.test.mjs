import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import vm from "node:vm";

const script = readFileSync(new URL("../public/admin.js", import.meta.url), "utf8");

function createPage(role = "supplier") {
  let document;
  class Element {
    constructor() {
      this.children = [];
      this.listeners = {};
      this.value = "";
      this.textContent = "";
      this.open = false;
      this.hidden = false;
      this.files = [];
      this.classList = { toggle() {} };
    }
    addEventListener(name, listener) { (this.listeners[name] ??= []).push(listener); }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    contains(node) { return this === node || this.children.some(child => child.contains(node)); }
    focus() { document.activeElement = this; }
    select() {}
    reportValidity() { return true; }
    setAttribute(name, value) { this[name] = value; }
    removeAttribute(name) { delete this[name]; }
    reset() { this.value = ""; }
    showModal() { this.open = true; }
    close() { if (this.open) { this.open = false; this.fire("close"); } }
    fire(name) {
      if (name === "click") this.focus();
      return Promise.all((this.listeners[name] || []).map(listener => listener({ preventDefault() {} })));
    }
  }
  const filename = role === "supplier" ? "supplier.html" : "admin.html";
  const html = readFileSync(new URL("../public/" + filename, import.meta.url), "utf8");
  const fields = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(match => [match[1], new Element()]));
  document = {
    body: { dataset: { role: role === "supplier" ? "supplier" : "admin" } },
    getElementById: id => fields[id], querySelectorAll: () => [],
    createElement: () => new Element(), createDocumentFragment: () => new Element(),
  };
  const window = new Element();
  window.confirm = () => true;
  const timers = new Map();
  let timerId = 0;
  let credentialResolver;
  let delayCredential = false;
  let issuedResolver;
  let responseRole = role;
  const requests = [];
  const order = {
    id: "GPT-SYNTHETIC", email: "synthetic@example.com", plan: "ChatGPT Plus",
    status: "pending", rechargeMethod: "account", hasCredential: false, canManage: false,
    supplierId: null, createdAt: new Date().toISOString(), deliveryStatus: "none", hasEvidence: false,
  };
  const credential = {
    rechargeMethod: "account", email: "synthetic@example.com", password: "synthetic-password",
    twoFactorSecret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", expiresAt: new Date(Date.now() + 3600000).toISOString(),
  };
  const context = {
    document, window, Date, Intl, Error, TypeError, AbortSignal, crypto: webcrypto,
    URL, Uint8Array, ArrayBuffer, DataView, BigInt,
    setTimeout(fn, duration) { timers.set(++timerId, { fn, duration }); return timerId; },
    clearTimeout(id) { timers.delete(id); }, setInterval: () => 1, clearInterval() {},
    navigator: { clipboard: { writeText: async () => {} } },
    async fetch(url, options) {
      const data = typeof options.body === "string" ? JSON.parse(options.body) : null;
      requests.push({ url, data });
      let result;
      if (url.endsWith("/login")) {
        result = { token: "synthetic-supplier-token", supplier: { name: "测试供应商" }, role: "supplier" };
      } else if (url.endsWith("/suppliers")) {
        result = { suppliers: [] };
      } else if (url.endsWith("/vouchers")) {
        result = await new Promise(resolve => { issuedResolver = resolve; });
      } else if (url.endsWith("/claim")) {
        Object.assign(order, { canManage: true, hasCredential: true, supplierId: "synthetic-supplier", status: "processing" });
        result = { order };
      } else if (url.endsWith("/baseline")) {
        order.baselineReady = true;
        result = { order };
      } else if (url.endsWith("/credential")) {
        result = delayCredential ? await new Promise(resolve => { credentialResolver = resolve; }) : credential;
      } else if (url.endsWith("/update")) {
        order.deliveryStatus = "verifying";
        result = { order };
      } else {
        result = { orders: [order], nextCursor: null, counts: {}, role: responseRole };
      }
      return { ok: true, status: 200, json: async () => result };
    },
  };
  vm.runInNewContext(script, context);
  function find(element, text) {
    if (element.textContent === text) return element;
    for (const child of element.children) { const match = find(child, text); if (match) return match; }
  }
  return {
    fields, order, requests, document, window, timers,
    button: text => find(fields.orders, text),
    setRole: value => { responseRole = value; },
    delayCredential: () => { delayCredential = true; },
    finishCredential: () => { delayCredential = false; credentialResolver(credential); },
    finishIssuance: result => issuedResolver(result),
    async login() {
      if (fields.username) fields.username.value = "synthetic-supplier";
      fields["access-key"].value = "synthetic-login-secret";
      await fields["login-form"].fire("submit");
    },
  };
}

test("供应商领取后立即更新，凭据与截图按订单状态开放", async () => {
  const page = createPage();
  await page.login();
  assert.equal(page.fields.workspace.hidden, false);
  assert.equal(page.button("查看登录凭据"), undefined);
  await page.button("领取订单").fire("click");
  assert(page.button("查看登录凭据"), "领取按钮保留焦点时也必须刷新操作");
  await page.button("查看登录凭据").fire("click");
  assert.equal(page.fields["credential-password"].type, "password");
  const clearTimer = [...page.timers.values()].find(timer => timer.duration > 5000);
  clearTimer.fn();
  assert.equal(page.fields["credential-password"].value, "");
  assert.equal(page.fields["credential-dialog"].open, false);

  page.delayCredential();
  const opening = page.button("查看登录凭据").fire("click");
  await page.fields["credential-close"].fire("click");
  page.finishCredential();
  await opening;
  assert.equal(page.fields["credential-password"].value, "", "已关闭弹窗必须忽略迟到响应");
  await page.button("提交充值结果").fire("click");
  const before = page.requests.length;
  await page.fields["evidence-complete"].fire("click");
  assert.equal(page.requests.length, before, "上号充值缺截图时不得提交完成");
  await page.fields["evidence-close"].fire("click");

  page.order.rechargeMethod = "session";
  page.order.baselineReady = false;
  await page.fields.reload.fire("click");
  assert.equal(page.button("查看登录凭据"), undefined);
  await page.button("充值前核对").fire("click");
  assert(page.button("查看登录凭据"));
  await page.button("提交充值结果").fire("click");
  await page.fields["evidence-complete"].fire("click");
  assert(page.button("核验中"));
  assert.equal(page.order.status, "processing");
  await page.window.fire("pagehide");
  assert.equal(page.fields.workspace.hidden, true);
});

test("管理员入口拒绝供应商身份，发卡结果与实际返回通道绑定", async () => {
  const page = createPage("root");
  page.setRole("supplier");
  await page.login();
  assert.match(page.fields["login-feedback"].textContent, /登录身份/);
  page.setRole("root");
  await page.login();
  page.fields["issue-method"].value = "";
  await page.fields["issue-form"].fire("submit");
  assert.equal(page.requests.filter(request => request.url.endsWith("/vouchers")).length, 0);
  page.fields["issue-method"].value = "session";
  page.fields.plan.value = "ChatGPT Plus";
  page.fields.count.value = "2";
  const issuing = page.fields["issue-form"].fire("submit");
  page.fields["issue-method"].value = "account";
  page.fields.plan.value = "ChatGPT Pro";
  page.finishIssuance({ rechargeMethod: "session", plan: "ChatGPT Plus", codes: ["synthetic-one", "synthetic-two"] });
  await issuing;
  assert.match(page.fields["codes-summary"].textContent, /Session 充值.*ChatGPT Plus.*2 张/);
});

test("动态验证码符合 RFC 6238 的 SHA-1 六位结果", async () => {
  const start = script.indexOf("async function totpCode");
  const end = script.indexOf("\n  function startTotp", start);
  const generate = vm.runInNewContext("(" + script.slice(start, end).trim() + ")", {
    crypto: webcrypto, Uint8Array, ArrayBuffer, DataView, BigInt, Date,
  });
  assert.equal(await generate("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59000), "287082");
});
