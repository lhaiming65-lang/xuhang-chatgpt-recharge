const formContent = document.querySelector("#form-content");
const verifyTemplate = formContent.innerHTML;
const accountCardTemplate = document.querySelector("#account-card-template").innerHTML;
const accountDetailsTemplate = document.querySelector("#account-details-template").innerHTML;
const guideContent = document.querySelector("#guide-content");
const sessionGuide = guideContent.innerHTML;
const sidebarSteps = document.querySelector(".self-service-steps");
const sessionSteps = sidebarSteps.innerHTML;
const methodButtons = [...document.querySelectorAll("[data-method]")];
const queryDialog = document.querySelector("#query-dialog");
const queryForm = document.querySelector("#query-form");
const queryInput = document.querySelector("#query-voucher");
const queryError = document.querySelector("#query-error");
const queryResult = document.querySelector("#query-result");
let currentCode = "";
let currentEmail = "";
let currentSessionInfo = "";
let selectedMethod = "session";
let currentAccount = null;
let currentPlan = "";
let viewingOrder = false;
let queryGeneration = 0;
let formGeneration = 0;
const activeRequests = new Set();
const methodNames = { session: "ChatGPT Session 充值", account: "ChatGPT 上号充值" };

const statuses = {
  pending: ["待处理", "商家已收到你的充值订单。"],
  processing: ["处理中", "商家正在处理这笔订单，请稍后查看。"],
  completed: ["已完成", "商家已确认处理完成，请登录 ChatGPT 核对会员状态。"],
  failed: ["处理失败", "请联系提供卡密的商家，凭订单编号核实原因。"],
};

function makeElement(tag, text, className) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (className) element.className = className;
  return element;
}

async function post(path, payload) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  activeRequests.add(controller);
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    });
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error("服务暂时无法响应，请稍后重试。");
    }
    if (!response.ok) throw new Error(result.error || "操作失败，请稍后重试。");
    return result;
  } catch (error) {
    if (error instanceof TypeError || error.name === "AbortError") {
      throw new Error("连接失败，请检查网络后重试。");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    activeRequests.delete(controller);
  }
}

function voucherCode(value) {
  const normalized = value.toUpperCase().replace(/[\s-]/g, "");
  if (!/^GPT[A-HJ-NP-Z2-9]{25}$/.test(normalized)) {
    throw new Error("卡密格式有误，请核对后重试。");
  }
  return normalized;
}

function clearCredentials() {
  currentEmail = "";
  currentSessionInfo = "";
  currentAccount = null;
  for (const id of ["session-info", "account-password", "account-two-factor"]) {
    const input = formContent.querySelector("#" + id);
    if (input) input.value = "";
  }
}

function updateMethodGuide() {
  const accountMode = selectedMethod === "account";
  for (const button of methodButtons) button.setAttribute("aria-pressed", String(button.dataset.method === selectedMethod));
  document.querySelector("#form-title").textContent = accountMode ? "上号充值" : "Session 充值信息";
  document.querySelector("#form-subtitle").textContent = accountMode
    ? "先验证卡密，再填写需要充值的账号登录资料。"
    : "填写卡密与登录信息，核对账号后提交充值订单。";
  sidebarSteps.innerHTML = accountMode ? `
    <li><span class="self-service-number" aria-hidden="true">1</span><div><h3>验证充值卡密</h3><p>输入绑定上号渠道的卡密，确认可用套餐。</p></div></li>
    <li><span class="self-service-number" aria-hidden="true">2</span><div><h3>填写账号资料</h3><p>填写目标账号邮箱、登录密码和用于生成验证码的 2FA 密钥。</p></div></li>
    <li><span class="self-service-number" aria-hidden="true">3</span><div><h3>授权并提交订单</h3><p>确认资料后，由商家登录账号处理充值。可在<button type="button" data-open="query">订单查询</button>查看进度。</p></div></li>` : sessionSteps;
  guideContent.innerHTML = accountMode ? `
    <ol class="guide-list"><li><b>验证充值卡密</b><p>输入绑定上号渠道的完整卡密，查看对应的 ChatGPT 套餐。渠道在生成卡密时锁定，仅可在绑定渠道兑换一次。</p></li><li><b>填写账号登录资料</b><p>输入需要充值的账号邮箱和密码，以及绑定验证器时保存的 Base32 2FA 密钥。请确认有权操作此账号，并授权商家处理这笔充值。</p></li><li><b>核对后提交</b><p>核对账号和套餐，提交后可凭原卡密查询订单进度。</p></li></ol>
    <details><summary>卡密提示渠道不匹配怎么办？</summary><p>选择卡密绑定的充值渠道后重新验证，也可向提供卡密的商家核实。卡密生成后渠道锁定。</p></details>
    <details><summary>2FA 密钥在哪里填写？</summary><p>卡密验证成功后会显示 2FA 密钥输入框。填写用于生成动态验证码的 Base32 密钥。</p></details>
    <details><summary>账号资料如何保存？</summary><p>资料会发送到本站核对，确认订单后加密暂存。商家最多可读取 24 小时，订单完成后删除。</p></details>` : sessionGuide;
}

async function perform(button, progress, errors, operation) {
  if (button.disabled) return;
  const title = button.textContent;
  errors.textContent = "";
  button.disabled = true;
  button.textContent = progress;
  button.setAttribute("aria-busy", "true");
  try {
    await operation();
  } catch (error) {
    errors.textContent = error.message || "操作失败，请稍后重试。";
  } finally {
    button.disabled = false;
    button.removeAttribute("aria-busy");
    button.textContent = title;
  }
}

function bindVerify() {
  const form = document.querySelector("#verify-form");
  const input = document.querySelector("#voucher");
  const sessionInput = form.querySelector("#session-info");
  const consent = form.querySelector("#session-consent");
  const hint = form.querySelector("#voucher-hint");
  const errors = form.querySelector("#verify-error");
  const originalHint = hint.textContent;
  let pendingCheck;
  const generation = formGeneration;

  async function inspectCard() {
    const original = input.value;
    const code = voucherCode(original);
    if (pendingCheck?.code !== code) {
      pendingCheck = { code, promise: post("/api/voucher/check", { code, rechargeMethod: "session" }) };
    }
    const activeCheck = pendingCheck;
    let result;
    try {
      result = await activeCheck.promise;
    } catch (error) {
      if (input.value !== original || generation !== formGeneration) return;
      throw error;
    } finally {
      if (pendingCheck === activeCheck) pendingCheck = null;
    }
    if (input.value !== original || generation !== formGeneration) return;
    hint.textContent = "已识别套餐：" + result.plan;
    if (result.order) {
      currentCode = code;
      showOrder(result.order);
      return;
    }
    return { code, plan: result.plan };
  }

  input.addEventListener("input", () => {
    hint.textContent = originalHint;
    errors.textContent = "";
  });
  input.addEventListener("blur", () => {
    if (input.value.trim()) inspectCard().catch(error => { errors.textContent = error.message; });
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!input.reportValidity()) return;
    perform(form.querySelector(".primary"), "正在核对…", errors, async () => {
      const voucher = await inspectCard();
      if (!voucher || !sessionInput.reportValidity() || !consent.reportValidity()) return;
      const sessionInfo = sessionInput.value.trim();
      if (!sessionInfo) {
        sessionInput.focus();
        throw new Error("请粘贴登录信息或 Access Token。");
      }
      input.readOnly = true;
      sessionInput.readOnly = true;
      consent.disabled = true;
      try {
        const result = await post("/api/orders/preview", { code: voucher.code, rechargeMethod: "session", sessionInfo, consent: true });
        if (generation !== formGeneration) return;
        currentCode = voucher.code;
        sessionInput.value = "";
        if (result.order) {
          showOrder(result.order);
          return;
        }
        currentEmail = result.email;
        currentSessionInfo = sessionInfo;
        showConfirmation(result.plan);
      } finally {
        input.readOnly = false;
        sessionInput.readOnly = false;
        consent.disabled = false;
      }
    });
  });
}

function showVerify(restoreFields) {
  formGeneration++;
  viewingOrder = false;
  const previousCode = currentCode;
  const previousSession = restoreFields ? currentSessionInfo : "";
  clearCredentials();
  currentCode = "";
  currentPlan = "";
  formContent.innerHTML = selectedMethod === "account" ? accountCardTemplate : verifyTemplate;
  const input = document.querySelector("#voucher");
  if (restoreFields) {
    input.value = "GPT-" + previousCode.slice(3).match(/.{5}/g).join("-");
    if (selectedMethod === "session") formContent.querySelector("#session-info").value = previousSession;
  }
  if (selectedMethod === "account") bindAccountCard();
  else bindVerify();
  input.focus();
}

function bindAccountCard() {
  const form = formContent.querySelector("#account-card-form");
  const input = form.querySelector("#voucher");
  const generation = formGeneration;
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!input.reportValidity()) return;
    perform(form.querySelector(".primary"), "正在验证…", form.querySelector(".error"), async () => {
      const code = voucherCode(input.value);
      input.readOnly = true;
      try {
        const result = await post("/api/voucher/check", { code, rechargeMethod: "account" });
        if (generation !== formGeneration) return;
        currentCode = code;
        currentPlan = result.plan;
        if (result.order) showOrder(result.order);
        else showAccountDetails();
      } finally {
        input.readOnly = false;
      }
    });
  });
}

function showAccountDetails() {
  formGeneration++;
  const generation = formGeneration;
  const previousAccount = currentAccount;
  clearCredentials();
  formContent.innerHTML = accountDetailsTemplate;
  const form = formContent.querySelector("#account-details-form");
  const email = form.querySelector("#account-email");
  const password = form.querySelector("#account-password");
  const twoFactor = form.querySelector("#account-two-factor");
  const consent = form.querySelector("#account-consent");
  const back = form.querySelector("#back-to-card");
  form.querySelector("#account-plan").textContent = currentPlan;
  if (previousAccount) {
    email.value = previousAccount.email;
    password.value = previousAccount.password;
    twoFactor.value = previousAccount.twoFactorSecret;
  }
  for (const button of form.querySelectorAll("[data-reveal]")) {
    button.addEventListener("click", () => {
      const input = form.querySelector("#" + button.dataset.reveal);
      const revealed = input.type === "password";
      input.type = revealed ? "text" : "password";
      button.textContent = revealed ? "隐藏" : "显示";
      button.setAttribute("aria-pressed", String(revealed));
      button.setAttribute("aria-label", button.textContent + (input === password ? "账号密码" : " 2FA 密钥"));
    });
  }
  back.addEventListener("click", () => showVerify(false));
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    perform(form.querySelector(".primary"), "正在核对…", form.querySelector(".error"), async () => {
      const account = { email: email.value.trim(), password: password.value, twoFactorSecret: twoFactor.value };
      const inputs = [email, password, twoFactor];
      for (const input of inputs) input.readOnly = true;
      consent.disabled = true;
      back.disabled = true;
      try {
        const result = await post("/api/orders/preview", { code: currentCode, rechargeMethod: "account", account, consent: true });
        if (generation !== formGeneration) return;
        if (result.order) {
          showOrder(result.order);
          return;
        }
        currentEmail = result.email;
        currentAccount = account;
        password.value = "";
        twoFactor.value = "";
        showConfirmation(result.plan);
      } finally {
        for (const input of inputs) input.readOnly = false;
        consent.disabled = false;
        back.disabled = false;
      }
    });
  });
  email.focus();
}

function showConfirmation(plan) {
  formGeneration++;
  const generation = formGeneration;
  formContent.innerHTML = `
    <form id="confirm-form" method="post">
      <section class="confirmation" aria-labelledby="confirm-title">
        <h3 id="confirm-title" tabindex="-1">确认充值信息</h3>
        <dl><dt>充值方式</dt><dd id="confirm-method"></dd><dt>充值套餐</dt><dd id="confirm-plan"></dd><dt>账号邮箱</dt><dd id="confirm-email"></dd></dl>
      </section>
      <p class="session-disclosure">请核对识别出的账号。提交后由商家处理充值，登录凭据加密暂存，商家最多可读取 24 小时，订单完成后删除。</p>
      <p class="error" aria-live="polite"></p>
      <div class="actions"><button type="button" class="secondary" id="back">返回修改</button><button type="submit" class="primary">确认并提交订单</button></div>
    </form>`;
  document.querySelector("#confirm-plan").textContent = plan;
  document.querySelector("#confirm-email").textContent = currentEmail;
  document.querySelector("#confirm-method").textContent = methodNames[selectedMethod];
  if (selectedMethod === "account") {
    const details = formContent.querySelector(".confirmation dl");
    for (const label of ["账号密码", "2FA 密钥"]) details.append(makeElement("dt", label), makeElement("dd", "••••••••"));
  }
  const form = document.querySelector("#confirm-form");
  const back = document.querySelector("#back");
  back.addEventListener("click", () => {
    if (selectedMethod === "account") showAccountDetails();
    else showVerify(true);
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    perform(form.querySelector(".primary"), "正在提交…", form.querySelector(".error"), async () => {
      back.disabled = true;
      try {
        const payload = { code: currentCode, rechargeMethod: selectedMethod, consent: true };
        if (selectedMethod === "account") payload.account = currentAccount;
        else payload.sessionInfo = currentSessionInfo;
        const result = await post("/api/orders/create", payload);
        if (generation === formGeneration) showOrder(result.order);
      } finally {
        back.disabled = false;
      }
    });
  });
  document.querySelector("#confirm-title").focus();
}

const dateFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
});

function orderCard(order) {
  const [label, explanation] = Object.hasOwn(statuses, order.status)
    ? statuses[order.status] : ["状态待确认", "请稍后重新查询订单。"];
  const card = makeElement("div", null, "result-card");
  const heading = makeElement("h3", label, "result-title");
  const details = makeElement("dl", null, "order-data");
  const updated = new Date(order.updatedAt);
  const items = [
    ["订单编号", order.id], ["充值方式", methodNames[order.rechargeMethod] || "历史充值订单"], ["兑换套餐", order.plan], ["账号邮箱", order.email],
    ["更新时间", Number.isNaN(updated.getTime()) ? "待确认" : dateFormatter.format(updated)],
  ];
  for (const [key, value] of items) details.append(makeElement("dt", key), makeElement("dd", value));
  card.append(heading, makeElement("p", explanation, "result-description"), details);
  return card;
}

function showOrder(order) {
  formGeneration++;
  viewingOrder = true;
  clearCredentials();
  formContent.innerHTML = `
    <div id="current-order" tabindex="-1" aria-live="polite"></div><p class="error" aria-live="polite"></p>
    <div class="actions"><button type="button" class="secondary" id="restart">兑换其他卡密</button><button type="button" class="primary" id="refresh">刷新订单状态</button></div>`;
  const container = formContent.querySelector("#current-order");
  container.append(orderCard(order));
  container.focus();
  document.querySelector("#restart").addEventListener("click", () => showVerify(false));
  const refresh = document.querySelector("#refresh");
  refresh.addEventListener("click", () => {
    perform(refresh, "正在查询…", formContent.querySelector(".error"), async () => {
      const result = await post("/api/orders/lookup", { code: currentCode });
      container.replaceChildren(orderCard(result.order));
    });
  });
}

document.addEventListener("click", event => {
    const trigger = event.target.closest("[data-open]");
    if (!trigger) return;
    const dialog = document.querySelector("#" + trigger.dataset.open + "-dialog");
    if (dialog === queryDialog && viewingOrder) queryInput.value = currentCode;
    dialog.showModal();
    if (dialog === queryDialog) queryInput.focus();
});
for (const dialog of document.querySelectorAll("dialog")) {
  dialog.querySelector(".close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
}

queryDialog.addEventListener("close", () => {
  queryGeneration++;
  queryForm.reset();
  queryError.textContent = "";
  queryResult.replaceChildren();
});
queryForm.addEventListener("submit", event => {
  event.preventDefault();
  const generation = queryGeneration;
  queryResult.replaceChildren();
  perform(queryForm.querySelector("button"), "正在查询…", queryError, async () => {
    try {
      const result = await post("/api/orders/lookup", { code: voucherCode(queryInput.value) });
      if (generation === queryGeneration) queryResult.append(orderCard(result.order));
    } catch (error) {
      if (generation === queryGeneration) throw error;
    }
  });
});
for (const button of methodButtons) {
  button.addEventListener("click", () => {
    if (selectedMethod === button.dataset.method) return;
    for (const controller of activeRequests) controller.abort();
    selectedMethod = button.dataset.method;
    updateMethodGuide();
    showVerify(false);
  });
}
bindVerify();

window.addEventListener("pagehide", () => {
  formGeneration++;
  queryGeneration++;
  for (const controller of activeRequests) controller.abort();
  activeRequests.clear();
  currentCode = "";
  clearCredentials();
  formContent.querySelector("form")?.reset();
  queryForm.reset();
});
window.addEventListener("pageshow", event => {
  if (event.persisted) showVerify(false);
});
