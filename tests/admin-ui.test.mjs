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
  let loginError = "";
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
      requests.push({ url, data, authorization: options.headers?.Authorization });
      let result;
      if (url.endsWith("/login")) {
        if (loginError) return { ok: false, status: 401, json: async () => ({ error: loginError }) };
        result = { token: "synthetic-" + role + "-token", supplier: { name: "测试供应商" }, name: "超级管理员", role };
      } else if (url.endsWith("/me")) {
        result = { role: responseRole, name: responseRole === "root" ? "超级管理员" : "测试供应商" };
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
    setLoginError: value => { loginError = value; },
    delayCredential: () => { delayCredential = true; },
    finishCredential: () => { delayCredential = false; credentialResolver(credential); },
    finishIssuance: result => issuedResolver(result),
    async login(username = "synthetic-" + role, password = "synthetic-login-secret") {
      fields.username.value = username;
      fields["access-key"].value = password;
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
  assert.equal(page.requests.filter(request => request.url.endsWith("/orders")).length, 0, "me 身份不匹配时不读取订单");
  assert.equal(page.fields["access-key"].value, "", "角色检查失败后清空密码");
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

test("超级管理员通过账号密码获取会话，后续请求与退出只使用令牌", async () => {
  const page = createPage("root");
  const password = " synthetic-password with spaces ";
  page.setLoginError("用户名或密码错误。");
  await page.login(" admin ", password);
  assert.equal(page.fields["access-key"].value, "");
  assert.equal(page.requests.length, 1, "登录失败时不可请求受保护接口");
  page.setLoginError("");
  await page.login(" admin ", password);
  const login = page.requests[1];
  assert.equal(login.url, "/api/admin/login");
  assert.deepEqual(login.data, { username: "admin", password });
  assert.equal(login.authorization, undefined, "登录请求不得把密码放入 Bearer");
  assert.equal(page.requests[2].url, "/api/admin/me");
  assert.equal(page.requests[3].url, "/api/admin/orders");
  assert.equal(page.fields["access-key"].value, "");
  assert.equal(page.fields.workspace.hidden, false);
  await page.fields.logout.fire("click");
  assert.equal(page.fields.workspace.hidden, true);
  assert.equal(page.fields.username.value, "");
  assert.equal(page.requests.at(-1).url, "/api/admin/logout");
  for (const request of page.requests.filter(request => !request.url.endsWith("/login"))) {
    assert.equal(request.authorization, "Bearer synthetic-root-token");
    assert(!request.authorization.includes(password));
  }
});

test("动态验证码符合 RFC 6238 的 SHA-1 六位结果", async () => {
  const start = script.indexOf("async function totpCode");
  const end = script.indexOf("\n  function startTotp", start);
  const generate = vm.runInNewContext("(" + script.slice(start, end).trim() + ")", {
    crypto: webcrypto, Uint8Array, ArrayBuffer, DataView, BigInt, Date,
  });
  assert.equal(await generate("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59000), "287082");
});
