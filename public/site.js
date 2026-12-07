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
const queryNotice = document.querySelector("#query-notice");
let currentCode = "";
let currentEmail = "";
let currentSessionInfo = "";
let selectedMethod = "session";
let currentAccount = null;
let currentPlan = "";
let viewingOrder = false;
let formGeneration = 0;
let mainOrderWatcher = null;
let queryOrderWatcher = null;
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

async function post(path, payload, signal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", abort, { once: true });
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
    signal?.removeEventListener("abort", abort);
    activeRequests.delete(controller);
  }
}

function orderIsTerminal(order) {
  return Boolean(order && !["verifying", "verification_failed"].includes(order.deliveryStatus)
    && ["completed", "failed"].includes(order.status));
}

// Each view owns its timer and request. Invalidating a view also discards late responses.
function createOrderWatcher({ isActive, render, errorNode, noticeNode, button }) {
  let code = "";
  let order = null;
  let signature = "";
  let stopped = true;
  let generation = 0;
  let timer = null;
  let controller = null;
  let pending = null;
  const canRun = () => !stopped && !document.hidden && isActive();

  function notice() {
    noticeNode.textContent = orderIsTerminal(order)
      ? "订单处理已结束，自动更新已停止。仍可手动查询。"
      : "每 5 秒自动更新订单状态，可随时手动查询。";
  }

  function pause() {
    generation++;
    clearTimeout(timer);
    timer = null;
    controller?.abort();
    controller = null;
    pending = null;
    button.removeAttribute("aria-busy");
  }

  function schedule() {
    clearTimeout(timer);
    if (canRun() && !orderIsTerminal(order)) timer = setTimeout(refresh, 5000);
  }

  function refresh() {
    if (!canRun() || pending) return pending;
    clearTimeout(timer);
    timer = null;
    const version = generation;
    const request = new AbortController();
    controller = request;
    button.setAttribute("aria-busy", "true");
    pending = (async () => {
      try {
        const result = await post("/api/orders/lookup", { code }, request.signal);
        if (version !== generation || !canRun()) return;
        if (!result.order) throw new Error("暂未获取到订单状态。");
        order = result.order;
        const nextSignature = JSON.stringify(order);
        if (signature !== nextSignature) {
          render(order);
          signature = nextSignature;
        }
        errorNode.textContent = "";
      } catch (error) {
        if (version !== generation || !canRun()) return;
        errorNode.textContent = (error.message || "暂时无法更新订单状态。")
          + (orderIsTerminal(order) ? " 可点击查询按钮重试。" : " 系统会自动重试，也可点击查询按钮重试。");
      } finally {
        if (version === generation) {
          pending = null;
          controller = null;
          button.removeAttribute("aria-busy");
          notice();
          schedule();
        }
      }
    })();
    return pending;
  }

  return {
    get code() { return code; },
    start(nextCode, initialOrder = null) {
      pause();
      code = nextCode;
      order = initialOrder;
      signature = initialOrder ? JSON.stringify(initialOrder) : "";
      stopped = false;
      errorNode.textContent = "";
      if (initialOrder) render(initialOrder);
      notice();
      if (initialOrder) schedule();
      else refresh();
    },
    refresh,
    pause,
    resume() { if (canRun() && !orderIsTerminal(order)) refresh(); },
    stop() { pause(); stopped = true; code = ""; order = null; },
  };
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
  mainOrderWatcher?.stop();
  mainOrderWatcher = null;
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
      <p class="session-disclosure" id="confirm-disclosure"></p>
      <p class="error" aria-live="polite"></p>
      <div class="actions"><button type="button" class="secondary" id="back">返回修改</button><button type="submit" class="primary">确认并提交订单</button></div>
    </form>`;
  document.querySelector("#confirm-plan").textContent = plan;
  document.querySelector("#confirm-email").textContent = currentEmail;
  document.querySelector("#confirm-method").textContent = methodNames[selectedMethod];
  document.querySelector("#confirm-disclosure").textContent = selectedMethod === "session"
    ? "请核对识别出的账号。提交后由供应商处理充值；本站会将 Session 登录凭据提交给 cat.freespaces.app 的订阅查询服务，核对充值前后的会员套餐和到期时间。登录凭据加密暂存，供应商最多可读取 24 小时，订单完成后删除。"
    : "请核对账号与套餐。提交后由供应商使用账号密码和 2FA 密钥登录充值。登录凭据加密暂存，供应商最多可读取 24 小时，订单完成后删除。";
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

function orderCard(order, code) {
  let [label, explanation] = Object.hasOwn(statuses, order.status)
    ? statuses[order.status] : ["状态待确认", "请稍后重新查询订单。"];
  if (order.deliveryStatus === "verifying") {
    label = "正在核验充值";
    explanation = "供应商已提交充值完成，系统正在核对充值前后的订阅状态。核验通过后才会显示已完成。";
  } else if (order.deliveryStatus === "verification_failed") {
    label = "充值待核实";
    explanation = "供应商已提交完成，但系统暂未核验到账。订单仍在处理中，商家核实后将继续更新进度。";
  }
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
  if(order.status==="completed"){
    const notice=makeElement("p",order.customerConfirmedAt?"你已确认充值完成。":"商家已完成充值，请登录账号核对后确认到账。","result-description");card.append(notice);
    if(order.customerConfirmedAt){details.append(makeElement("dt","客户确认时间"),makeElement("dd",dateFormatter.format(new Date(order.customerConfirmedAt))));}
    else {const confirm=makeElement("button","确认充值完成","primary");confirm.type="button";confirm.addEventListener("click",async()=>{if(!window.confirm("确认会员已到账，完成本次订单？"))return;confirm.disabled=true;try{const result=await post("/api/orders/confirm",{code,id:order.id});if(card.isConnected)card.replaceWith(orderCard(result.order,code));}catch(error){notice.textContent=error.message;confirm.disabled=false;}});card.append(confirm);}
  }
  return card;
}

function showOrder(order) {
  mainOrderWatcher?.stop();
  formGeneration++;
  viewingOrder = true;
  clearCredentials();
  formContent.innerHTML = `
    <div id="current-order" tabindex="-1" aria-live="polite"></div><p class="order-sync" id="order-notice"></p><p class="error" aria-live="polite"></p>
    <div class="actions"><button type="button" class="secondary" id="restart">兑换其他卡密</button><button type="button" class="primary" id="refresh">刷新订单状态</button></div>`;
  const container = formContent.querySelector("#current-order");
  document.querySelector("#restart").addEventListener("click", () => showVerify(false));
  const refresh = document.querySelector("#refresh");
  mainOrderWatcher = createOrderWatcher({
    isActive: () => viewingOrder && !queryDialog.open && container.isConnected,
    render: nextOrder => container.replaceChildren(orderCard(nextOrder,currentCode)),
    errorNode: formContent.querySelector(".error"),
    noticeNode: formContent.querySelector("#order-notice"),
    button: refresh,
  });
  mainOrderWatcher.start(currentCode, order);
  refresh.addEventListener("click", () => mainOrderWatcher?.refresh());
  container.focus();
}

document.addEventListener("click", event => {
    const trigger = event.target.closest("[data-open]");
    if (!trigger) return;
    const dialog = document.querySelector("#" + trigger.dataset.open + "-dialog");
    if (dialog === queryDialog && viewingOrder) queryInput.value = currentCode;
    dialog.showModal();
    if (dialog === queryDialog) {
      mainOrderWatcher?.pause();
      queryInput.focus();
    }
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
  queryOrderWatcher?.stop();
  queryOrderWatcher = null;
  queryForm.reset();
  queryError.textContent = "";
  queryResult.replaceChildren();
  queryNotice.textContent = "";
  mainOrderWatcher?.resume();
});
queryInput.addEventListener("input", () => {
  queryOrderWatcher?.stop();
  queryOrderWatcher = null;
  queryResult.replaceChildren();
  queryError.textContent = "";
  queryNotice.textContent = "";
});
queryForm.addEventListener("submit", event => {
  event.preventDefault();
  try {
    const code = voucherCode(queryInput.value);
    if (queryOrderWatcher?.code === code) {
      queryOrderWatcher.refresh();
      return;
    }
    queryOrderWatcher?.stop();
    queryResult.replaceChildren();
    queryOrderWatcher = createOrderWatcher({
      isActive: () => queryDialog.open,
      render: order => queryResult.replaceChildren(orderCard(order,code)),
      errorNode: queryError,
      noticeNode: queryNotice,
      button: queryForm.querySelector("button"),
    });
    queryOrderWatcher.start(code);
  } catch (error) {
    queryError.textContent = error.message;
  }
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
  mainOrderWatcher?.stop();
  queryOrderWatcher?.stop();
  mainOrderWatcher = null;
  queryOrderWatcher = null;
  if (queryDialog.open) queryDialog.close();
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
document.addEventListener("visibilitychange", () => {
  for (const watcher of [mainOrderWatcher, queryOrderWatcher]) {
    if (document.hidden) watcher?.pause();
    else watcher?.resume();
  }
});
