const formContent = document.querySelector("#form-content");
const verifyTemplate = formContent.innerHTML;
const queryDialog = document.querySelector("#query-dialog");
const queryForm = document.querySelector("#query-form");
const queryInput = document.querySelector("#query-voucher");
const queryError = document.querySelector("#query-error");
const queryResult = document.querySelector("#query-result");
let currentCode = "";
let currentEmail = "";
let viewingOrder = false;
let queryGeneration = 0;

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
  let response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new Error("连接失败，请检查网络后重试。");
  }
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("服务暂时无法响应，请稍后重试。");
  }
  if (!response.ok) throw new Error(result.error || "操作失败，请稍后重试。");
  return result;
}

function voucherCode(value) {
  const normalized = value.toUpperCase().replace(/[\s-]/g, "");
  if (!/^GPT[A-HJ-NP-Z2-9]{25}$/.test(normalized)) {
    throw new Error("卡密格式有误，请核对后重试。");
  }
  return normalized;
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
  const emailInput = form.querySelector("#account-email");
  const hint = form.querySelector("#voucher-hint");
  const errors = form.querySelector("#verify-error");
  const originalHint = hint.textContent;
  let pendingCheck;

  async function inspectCard() {
    const original = input.value;
    const code = voucherCode(original);
    if (pendingCheck?.code !== code) {
      pendingCheck = { code, promise: post("/api/voucher/check", { code }) };
    }
    const activeCheck = pendingCheck;
    let result;
    try {
      result = await activeCheck.promise;
    } catch (error) {
      if (input.value !== original || !form.isConnected) return;
      throw error;
    } finally {
      if (pendingCheck === activeCheck) pendingCheck = null;
    }
    if (input.value !== original || !form.isConnected) return;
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
      if (!voucher || !emailInput.reportValidity()) return;
      currentCode = voucher.code;
      currentEmail = emailInput.value.trim();
      showConfirmation(voucher.plan);
    });
  });
}

function showVerify(restoreFields) {
  viewingOrder = false;
  formContent.innerHTML = verifyTemplate;
  const input = document.querySelector("#voucher");
  if (restoreFields) {
    input.value = "GPT-" + currentCode.slice(3).match(/.{5}/g).join("-");
    formContent.querySelector("#account-email").value = currentEmail;
  }
  currentCode = "";
  currentEmail = "";
  bindVerify();
  input.focus();
}

function showConfirmation(plan) {
  formContent.innerHTML = `
    <form id="confirm-form">
      <section class="confirmation" aria-labelledby="confirm-title">
        <h3 id="confirm-title" tabindex="-1">确认充值信息</h3>
        <dl><dt>充值套餐</dt><dd id="confirm-plan"></dd><dt>账号邮箱</dt><dd id="confirm-email"></dd></dl>
      </section>
      <p class="error" aria-live="polite"></p>
      <div class="actions"><button type="button" class="secondary" id="back">返回修改</button><button type="submit" class="primary">确认并提交订单</button></div>
    </form>`;
  document.querySelector("#confirm-plan").textContent = plan;
  document.querySelector("#confirm-email").textContent = currentEmail;
  const form = document.querySelector("#confirm-form");
  const back = document.querySelector("#back");
  back.addEventListener("click", () => showVerify(true));
  form.addEventListener("submit", event => {
    event.preventDefault();
    perform(form.querySelector(".primary"), "正在提交…", form.querySelector(".error"), async () => {
      back.disabled = true;
      try {
        const result = await post("/api/orders/create", { code: currentCode, email: currentEmail });
        showOrder(result.order);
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
    ["订单编号", order.id], ["兑换套餐", order.plan], ["账号邮箱", order.email],
    ["更新时间", Number.isNaN(updated.getTime()) ? "待确认" : dateFormatter.format(updated)],
  ];
  for (const [key, value] of items) details.append(makeElement("dt", key), makeElement("dd", value));
  card.append(heading, makeElement("p", explanation, "result-description"), details);
  return card;
}

function showOrder(order) {
  viewingOrder = true;
  currentEmail = "";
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

for (const trigger of document.querySelectorAll("[data-open]")) {
  trigger.addEventListener("click", () => {
    const dialog = document.querySelector("#" + trigger.dataset.open + "-dialog");
    if (dialog === queryDialog && viewingOrder) queryInput.value = currentCode;
    dialog.showModal();
    if (dialog === queryDialog) queryInput.focus();
  });
}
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
bindVerify();
