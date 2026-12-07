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
    fire(name, details = {}) {
      if (name === "click") this.focus();
      const event = { ...details, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      return Promise.all((this.listeners[name] || []).map(listener => listener(event))).then(() => event);
    }
  }
  const filename = role === "supplier" ? "supplier.html" : "admin.html";
  const html = readFileSync(new URL("../public/" + filename, import.meta.url), "utf8");
  const fields = Object.fromEntries([...html.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)].map(match => [match[1], Object.assign(new Element(), {
    hidden: /\shidden(?:\s|>)/.test(match[0]), required: /\srequired(?:\s|>)/.test(match[0]),
  })]));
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
  let baselineOutcome = "ready";
  let baselineDelayed = false;
  let baselineResolver;
  const requests = [];
  const copied = [];
  const delayedEvidence = new Set();
  const evidenceResolvers = { GET: [], POST: [] };
  const createdUrls = new Map();
  const revokedUrls = [];
  let urlId = 0;
  const savedImage = new Blob(["synthetic-saved-image"], { type: "image/png" });
  const order = {
    id: "GPT-SYNTHETIC", email: "synthetic@example.com", plan: "ChatGPT Plus",
    status: "pending", rechargeMethod: "account", hasCredential: false, canManage: false,
    supplierId: null, createdAt: new Date().toISOString(), deliveryStatus: "none", hasEvidence: false,
  };
  const credential = {
    rechargeMethod: "account", email: "synthetic@example.com", password: "synthetic-password",
    twoFactorSecret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", expiresAt: new Date(Date.now() + 3600000).toISOString(),
  };
  const currentCredential = () => order.rechargeMethod === "session"
    ? { rechargeMethod: "session", accessToken: "synthetic-session-access-token", expiresAt: credential.expiresAt }
    : credential;
  const context = {
    document, window, Date, Intl, Error, TypeError, AbortSignal, crypto: webcrypto,
    URL: {
      createObjectURL(blob) { const url = "blob:synthetic-" + ++urlId; createdUrls.set(url, blob); return url; },
      revokeObjectURL(url) { revokedUrls.push(url); },
    }, Uint8Array, ArrayBuffer, DataView, BigInt,
    setTimeout(fn, duration) { timers.set(++timerId, { fn, duration }); return timerId; },
    clearTimeout(id) { timers.delete(id); }, setInterval: () => 1, clearInterval() {},
    navigator: { clipboard: { writeText: async value => { copied.push(value); } } },
    async fetch(url, options) {
      const data = typeof options.body === "string" ? JSON.parse(options.body) : null;
      requests.push({ url, data, authorization: options.headers?.Authorization, body: options.body, method: options.method || "GET", contentType: options.headers?.["Content-Type"] });
      let result;
      if (url.includes("/evidence?id=")) {
        const method = options.method || "GET";
        if (delayedEvidence.has(method)) await new Promise(resolve => { evidenceResolvers[method].push(resolve); });
        return { ok: true, status: 200, json: async () => ({ ok: true }), blob: async () => savedImage };
      } else if (url.endsWith("/login")) {
        if (loginError) return { ok: false, status: 401, json: async () => ({ error: loginError }) };
        result = { token: "synthetic-" + role + "-token", supplier: { name: "测试供应商" }, name: "超级管理员", role };
      } else if (url.endsWith("/me")) {
        result = { role: responseRole, name: responseRole === "root" ? "超级管理员" : "测试供应商" };
      } else if (url.endsWith("/pricing")) {
        result = { pricing: [] };
      } else if (url.endsWith("/suppliers")) {
        result = { suppliers: [] };
      } else if (url.endsWith("/vouchers")) {
        result = await new Promise(resolve => { issuedResolver = resolve; });
      } else if (url.endsWith("/claim")) {
        Object.assign(order, { canManage: true, hasCredential: true, supplierId: "synthetic-supplier", status: "processing" });
        result = { order };
      } else if (url.endsWith("/baseline")) {
        if (baselineDelayed) await new Promise(resolve => { baselineResolver = resolve; });
        if (baselineOutcome === "error") return { ok: false, status: 503, json: async () => ({ error: "synthetic-baseline-unavailable" }) };
        order.baselineReady = baselineOutcome === "ready";
        order.baselineMessage = order.baselineReady ? "" : "充值前状态暂未核实，不影响查看 Session；自动确认完成仍需核验。";
        result = { order };
      } else if (url.endsWith("/credential")) {
        result = delayCredential ? await new Promise(resolve => { credentialResolver = resolve; }) : currentCredential();
      } else if (url.endsWith("/update")) {
        order.deliveryStatus = order.rechargeMethod === "account" ? "completed" : "verifying";
        if (order.rechargeMethod === "account") order.status = "completed";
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
    fields, order, requests, document, window, timers, createdUrls, revokedUrls, copied,
    button: text => find(fields.orders, text),
    setRole: value => { responseRole = value; },
    setLoginError: value => { loginError = value; },
    delayCredential: () => { delayCredential = true; },
    finishCredential: () => { delayCredential = false; credentialResolver(currentCredential()); },
    setBaselineOutcome: value => { baselineOutcome = value; },
    delayBaseline: () => { baselineDelayed = true; },
    finishBaseline: () => { assert(baselineResolver, "必须先发起充值前核对"); baselineDelayed = false; baselineResolver(); },
    finishIssuance: result => issuedResolver(result),
    delayEvidence: method => { delayedEvidence.add(method); },
    finishEvidence: method => { assert(evidenceResolvers[method].length, "必须先发起待完成的截图请求"); evidenceResolvers[method].shift()(); },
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
  assert(page.button("查看 Session"), "充值前核对不应阻挡已领取订单的 Session");
  assert.equal(page.button("提交充值结果"), undefined, "未核对时仍不可完成充值");
  await page.button("充值前核对").fire("click");
  assert(page.button("查看 Session"));
  await page.button("提交充值结果").fire("click");
  await page.fields["evidence-complete"].fire("click");
  assert(page.button("核验中"));
  assert.equal(page.order.status, "processing");
  await page.window.fire("pagehide");
  assert.equal(page.fields.workspace.hidden, true);
});

test("Session 领取后自动展示并可复制，充值前核对失败不隐藏凭据", async () => {
  for (const outcome of ["unverified", "error"]) {
    const page = createPage();
    Object.assign(page.order, { rechargeMethod: "session", baselineReady: false });
    page.setBaselineOutcome(outcome);
    await page.login();
    assert.equal(page.button("查看 Session"), undefined, "待领取队列不能直接读取 Session");
    await page.button("领取订单").fire("click");
    assert.equal(page.fields["credential-dialog"].open, true);
    assert.equal(page.fields["credential-value"].value, "synthetic-session-access-token");
    assert.equal(page.fields["credential-copy"].disabled, false);
    assert.equal(page.document.activeElement, page.fields["credential-close"], "后台核对不抢弹窗焦点");
    assert.equal(page.order.supplierId, "synthetic-supplier");
    assert.equal(page.order.baselineReady, false);
    assert.equal(page.button("提交充值结果"), undefined, "查看凭据不应放松完成核验规则");
    assert(!JSON.stringify(page.fields.orders).includes("synthetic-session-access-token"), "Session 不得进入订单列表");
    const baseline = page.requests.find(request => request.url.endsWith("/baseline"));
    assert.deepEqual(baseline.data, { id: page.order.id });
    await page.fields["credential-copy"].fire("click");
    assert.equal(page.copied.at(-1), "synthetic-session-access-token");
    [...page.timers.values()].find(timer => timer.duration > 5000).fn();
    assert.equal(page.fields["credential-value"].value, "");
    assert.equal(page.fields["credential-dialog"].open, false);
  }
});

test("充值前核对一直未返回也不阻挡 Session，关闭后迟到结果不能重开窗口", { timeout: 1000 }, async () => {
  const page = createPage();
  Object.assign(page.order, { rechargeMethod: "session", baselineReady: false });
  page.delayBaseline();
  await page.login();
  await page.button("领取订单").fire("click");
  assert.equal(page.fields["credential-value"].value, "synthetic-session-access-token");
  assert.equal(page.order.baselineReady, false);
  assert(page.button("查看 Session"));
  await page.fields["credential-close"].fire("click");
  page.finishBaseline();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.fields["credential-dialog"].open, false);
  assert.equal(page.fields["credential-value"].value, "");
  assert.equal(page.requests.filter(request => request.url.endsWith("/credential")).length, 1);
  await page.button("查看 Session").fire("click");
  assert.equal(page.fields["credential-value"].value, "synthetic-session-access-token");
  await page.window.fire("pagehide");
  assert.equal(page.fields["credential-value"].value, "");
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

function screenshot(type = "image/png", size = 32) {
  return Object.assign(new Blob([new Uint8Array(size)], { type }), { name: "synthetic-screenshot" });
}

function pasteImage(page, file) {
  return page.fields["evidence-dialog"].fire("paste", {
    clipboardData: { items: [{ kind: "file", type: file.type, getAsFile: () => file }] },
  });
}

async function processingAccount(role = "supplier", hasEvidence = false) {
  const page = createPage(role);
  Object.assign(page.order, { status: "processing", canManage: true, hasCredential: true, supplierId: "synthetic-supplier", hasEvidence });
  await page.login();
  return page;
}

for (const role of ["supplier", "root"]) test(`${role} 粘贴截图只预览，显式保存后上号订单才能完成`, async () => {
  const page = await processingAccount(role);
  assert.equal(page.fields["evidence-file"].required, false, "粘贴无需为文件输入框赋值");
  await page.button("提交充值结果").fire("click");
  const first = screenshot();
  const event = await pasteImage(page, first);
  assert.equal(event.defaultPrevented, true);
  const preview = page.fields["evidence-selected-image"].src;
  assert.equal(page.createdUrls.get(preview), first);
  assert.equal(page.order.hasEvidence, false);
  assert.equal(page.requests.filter(request => request.url.includes("/evidence?")).length, 0, "粘贴不得自动上传");
  await page.fields["evidence-complete"].fire("click");
  assert.equal(page.requests.filter(request => request.url.endsWith("/update")).length, 0);

  page.delayEvidence("POST");
  const saving = page.fields["evidence-form"].fire("submit");
  assert.equal(page.fields["evidence-file"].disabled, true);
  assert.equal(page.order.hasEvidence, false, "服务器确认保存前不可标记已有凭证");
  await pasteImage(page, screenshot("image/jpeg"));
  assert.equal(page.fields["evidence-selected-image"].src, preview, "上传期间粘贴不能替换文件");
  page.finishEvidence("POST");
  await saving;
  const upload = page.requests.find(request => request.url.includes("/evidence?") && request.method === "POST");
  assert.equal(upload.body, first);
  assert.equal(upload.contentType, "image/png");
  assert.equal(upload.authorization, "Bearer synthetic-" + role + "-token");
  assert.equal(page.order.hasEvidence, true);
  assert.equal(page.fields["evidence-image"].src, preview);
  assert.equal(page.fields["evidence-selected"].hidden, true);
  assert(!page.revokedUrls.includes(preview), "保存时移交预览URL，不能提前释放");

  await pasteImage(page, screenshot("image/webp"));
  await page.fields["evidence-complete"].fire("click");
  assert.equal(page.requests.filter(request => request.url.endsWith("/update")).length, 0, "已有旧图也必须先处理新待保存图片");
  await page.fields["evidence-clear"].fire("click");
  await page.fields["evidence-complete"].fire("click");
  assert.equal(page.requests.filter(request => request.url.endsWith("/update")).length, 1);
  assert.equal(page.order.status, "completed");
  assert.equal(page.fields["evidence-dialog"].open, false);
  assert(page.revokedUrls.includes(preview));
});

test("截图验证保留有效待保存文件，支持选择与粘贴，并在关闭时释放预览", async () => {
  const page = await processingAccount();
  await page.button("提交充值结果").fire("click");
  const textPaste = await page.fields["evidence-dialog"].fire("paste", { clipboardData: { items: [{ kind: "string", type: "text/plain" }] } });
  assert.equal(textPaste.defaultPrevented, false, "普通文字粘贴不应被拦截");
  assert.equal(page.createdUrls.size, 0);
  await pasteImage(page, screenshot());
  const firstPreview = page.fields["evidence-selected-image"].src;
  for (const file of [screenshot("image/gif"), screenshot("image/png", 5 * 1024 * 1024 + 1), screenshot("image/webp", 0)]) {
    await pasteImage(page, file);
    assert.equal(page.fields["evidence-selected-image"].src, firstPreview);
    assert.match(page.fields["evidence-feedback"].textContent, /已保留上一张/);
  }
  const selected = screenshot("image/jpeg");
  page.fields["evidence-file"].files = [selected];
  page.fields["evidence-file"].value = "C:\\fakepath\\synthetic.jpg";
  await page.fields["evidence-file"].fire("change");
  assert(page.revokedUrls.includes(firstPreview));
  assert.equal(page.fields["evidence-file"].value, "C:\\fakepath\\synthetic.jpg");
  const fallback = screenshot("image/webp");
  await page.fields["evidence-dialog"].fire("paste", { clipboardData: { files: [fallback] } });
  assert.equal(page.createdUrls.get(page.fields["evidence-selected-image"].src), fallback);
  assert.equal(page.fields["evidence-file"].value, "");
  await page.fields["evidence-close"].fire("click");
  assert.equal(page.fields["evidence-selected-image"].src, undefined);
  assert.equal(page.fields["evidence-selected"].hidden, true);
  for (const url of page.createdUrls.keys()) assert(page.revokedUrls.includes(url));
  assert.equal(page.requests.filter(request => request.url.includes("/evidence?")).length, 0);
});

test("打开时的旧截图响应晚到，不覆盖新粘贴并已保存的图片", async () => {
  const page = await processingAccount("supplier", true);
  page.delayEvidence("GET");
  const opening = page.button("提交充值结果").fire("click");
  await pasteImage(page, screenshot());
  const preview = page.fields["evidence-selected-image"].src;
  await page.fields["evidence-form"].fire("submit");
  page.finishEvidence("GET");
  await opening;
  assert.equal(page.fields["evidence-image"].src, preview);
  assert.equal(page.createdUrls.size, 1, "过期响应不可创建新预览URL");
  await pasteImage(page, screenshot("image/jpeg"));
  await page.fields["evidence-close"].fire("click");
  assert.equal(page.fields["evidence-image"].src, undefined);
  for (const url of page.createdUrls.keys()) assert(page.revokedUrls.includes(url));
});

test("旧会话上传晚到，不清理新弹窗的待保存图片或解除新上传的锁定", async () => {
  const page = await processingAccount();
  page.delayEvidence("POST");
  await page.button("提交充值结果").fire("click");
  await pasteImage(page, screenshot());
  const oldUpload = page.fields["evidence-form"].fire("submit");
  await page.window.fire("pagehide");
  await page.login();
  await page.button("提交充值结果").fire("click");
  await pasteImage(page, screenshot("image/jpeg"));
  const freshPreview = page.fields["evidence-selected-image"].src;
  const newUpload = page.fields["evidence-form"].fire("submit");
  page.finishEvidence("POST");
  await oldUpload;
  assert.equal(page.fields["evidence-file"].disabled, true);
  assert.equal(page.fields["evidence-selected-image"].src, freshPreview);
  assert.equal(page.order.hasEvidence, false);
  page.finishEvidence("POST");
  await newUpload;
  assert.equal(page.fields["evidence-file"].disabled, false);
  assert.equal(page.fields["evidence-image"].src, freshPreview);
  assert.equal(page.order.hasEvidence, true);
});

test("动态验证码符合 RFC 6238 的 SHA-1 六位结果", async () => {
  const start = script.indexOf("async function totpCode");
  const end = script.indexOf("\n  function startTotp", start);
  const generate = vm.runInNewContext("(" + script.slice(start, end).trim() + ")", {
    crypto: webcrypto, Uint8Array, ArrayBuffer, DataView, BigInt, Date,
  });
  assert.equal(await generate("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59000), "287082");
});

 test("Supplier navigation excludes administrator and customer portals",()=>{
 const html=readFileSync(new URL("../public/supplier.html",import.meta.url),"utf8");
 assert(!html.includes('href="/admin"'));assert(!html.includes('href="/"'));assert(html.includes('id="logout"'));
 });

test("价格配置在首次登录后即可加载四类表单并保存，不依赖退出登录",async()=>{
 const page=createPage("root");await page.login();
 await page.fields["pricing-load"].fire("click");
 const forms=page.fields["pricing-forms"].children;assert.equal(forms.length,4);
 const form=forms[0];const sale=form.children[2].children[0],cost=form.children[3].children[0];sale.value="200.00";cost.value="5.00";
 await form.fire("submit");const saved=page.requests.filter(r=>r.url.endsWith("/pricing")&&r.data.action==="save");assert.equal(saved.length,1);assert.equal(saved[0].data.sale,"200.00");assert.equal(saved[0].data.extraCost,"5.00");
});

test("订单每页数量切换传递给列表接口并重置到第一页",async()=>{
 const page=createPage();await page.login();page.fields["orders-page-size"].value="5";
 await page.fields["orders-page-size"].fire("change");
 const calls=page.requests.filter(r=>r.url.endsWith("/orders"));assert.equal(calls.at(-1).data.limit,5);assert.equal(calls.at(-1).data.cursor,undefined);
});

test("登录和修改密码可独立显示隐藏且不更改输入值",async()=>{
 const page=createPage("root");
 for(const id of ["access-key","admin-current-password","admin-new-password","admin-confirm-password"]){const input=page.fields[id],button=page.fields[id+"-toggle"];input.type="password";input.value="synthetic-visible-password";await button.fire("click");assert.equal(input.type,"text");assert.equal(input.value,"synthetic-visible-password");await button.fire("click");assert.equal(input.type,"password");assert.equal(input.value,"synthetic-visible-password");}
});
