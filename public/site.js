const formContent = document.querySelector("#form-content");
const verifyTemplate = formContent.innerHTML;
const steps = [...document.querySelectorAll(".stepper li")];
const queryDialog = document.querySelector("#query-dialog");
const queryForm = document.querySelector("#query-form");
const queryInput = document.querySelector("#query-voucher");
const queryError = document.querySelector("#query-error");
const queryResult = document.querySelector("#query-result");
let currentCode = "";
let currentPlan = "";
let stage = 1;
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

function setStep(number) {
  stage = number;
  steps.forEach((step, index) => {
    if (index + 1 === number) step.setAttribute("aria-current", "step");
    else step.removeAttribute("aria-current");
    step.classList.toggle("done", index + 1 < number);
    step.querySelector("span").textContent = index + 1 < number ? "✓" : String(index + 1);
  });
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
  form.addEventListener("submit", event => {
    event.preventDefault();
    const code = input.value.trim();
    perform(form.querySelector("button"), "正在验证…", document.querySelector("#verify-error"), async () => {
      const result = await post("/api/voucher/check", { code });
      currentCode = code;
      currentPlan = result.plan;
      if (result.order) showOrder(result.order);
      else showAccount();
    });
  });
}

function showVerify(restoreCode) {
  setStep(1);
  formContent.innerHTML = verifyTemplate;
  const input = document.querySelector("#voucher");
  if (restoreCode) input.value = currentCode;
  currentCode = "";
  currentPlan = "";
  bindVerify();
  input.focus();
}

function showAccount() {
  setStep(2);
  formContent.innerHTML = `
    <form id="account-form">
      <div class="info-line"><span>本次兑换套餐</span><strong id="plan-name"></strong></div>
      <label for="account-email">ChatGPT 账号邮箱</label>
      <div class="field"><svg class="icon"><use href="#mail"/></svg><input id="account-email" type="email" autocomplete="email" maxlength="254" placeholder="请输入接收充值的邮箱" required></div>
      <p class="field-help">提交前请确认邮箱拼写准确，订单将使用此账号处理。</p>
      <p class="error" aria-live="polite"></p>
      <div class="actions"><button type="button" class="secondary" id="back">上一步</button><button type="submit" class="primary">确认并提交订单</button></div>
    </form>`;
  document.querySelector("#plan-name").textContent = currentPlan;
  const form = document.querySelector("#account-form");
  const emailInput = document.querySelector("#account-email");
  const back = document.querySelector("#back");
  back.addEventListener("click", () => showVerify(true));
  form.addEventListener("submit", event => {
    event.preventDefault();
    perform(form.querySelector(".primary"), "正在提交…", form.querySelector(".error"), async () => {
      back.disabled = true;
      emailInput.readOnly = true;
      try {
        const result = await post("/api/orders/create", { code: currentCode, email: emailInput.value.trim() });
        showOrder(result.order);
      } finally {
        back.disabled = false;
        emailInput.readOnly = false;
      }
    });
  });
  emailInput.focus();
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
  setStep(3);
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
    if (dialog === queryDialog && stage === 3) queryInput.value = currentCode;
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
      const result = await post("/api/orders/lookup", { code: queryInput.value.trim() });
      if (generation === queryGeneration) queryResult.append(orderCard(result.order));
    } catch (error) {
      if (generation === queryGeneration) throw error;
    }
  });
});
bindVerify();
