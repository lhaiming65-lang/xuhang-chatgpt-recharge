(() => {
  "use strict";
  const field = (id) => document.getElementById(id);
  const names = { pending: "待处理", processing: "处理中", completed: "已完成", failed: "失败" };
  const actions = { pending: "重新排队", processing: "开始处理", completed: "标记完成", failed: "标记失败" };
  const destinations = {
    pending: ["processing", "completed", "failed"],
    processing: ["completed", "failed"],
    completed: [],
    failed: ["pending"]
  };
  const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });
  let bearer = "";
  let generation = 0;
  let loadId = 0;
  let cursors = [null];
  let nextCursor = null;
  let selection = null;
  let saving = false;
  let credentialRequest = 0;
  let credentialTimer;

  function feedback(id, message = "", error = false) {
    const target = field(id);
    target.textContent = message;
    target.classList.toggle("error", error);
  }

  function clearSession(message = "") {
    generation++;
    loadId++;
    bearer = "";
    selection = null;
    saving = false;
    clearCredential();
    if (field("credential-dialog").open) field("credential-dialog").close();
    if (field("confirm-dialog").open) field("confirm-dialog").close();
    field("login-form").reset();
    field("issue-form").reset();
    field("codes").value = "";
    field("codes-panel").hidden = true;
    field("orders").replaceChildren();
    field("filter").value = "";
    cursors = [null];
    nextCursor = null;
    for (const id of ["login", "issue", "commit", "cancel"]) field(id).disabled = false;
    field("logout").hidden = true;
    field("workspace").hidden = true;
    field("login-panel").hidden = false;
    feedback("issue-feedback");
    feedback("orders-feedback");
    feedback("login-feedback", message, Boolean(message));
    field("access-key").focus();
  }

  async function post(path, payload, key = bearer) {
    const response = await fetch("/api/admin/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      body: JSON.stringify(payload),
      cache: "no-store",
      redirect: "error",
      credentials: "same-origin"
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401 && bearer && bearer === key) clearSession("运营密钥已失效，请重新登录。");
      throw new Error(result.error || "操作暂时无法完成，请稍后重试。");
    }
    return result;
  }

  const errorText = (error) => error instanceof TypeError ? "连接失败，请检查网络后重试。" : error.message;

  function cell(row, text, className) {
    const node = document.createElement("td");
    const content = document.createElement("span");
    if (className) content.className = className;
    content.textContent = text;
    node.append(content);
    row.append(node);
    return node;
  }

  function detail(node, text) {
    const child = document.createElement("span");
    child.className = "detail";
    child.textContent = text;
    node.append(child);
  }

  function openConfirmation(order, status) {
    selection = { order, status };
    field("confirm-id").textContent = order.id;
    field("confirm-email").textContent = order.email;
    field("confirm-plan").textContent = order.plan;
    field("confirm-status").textContent = names[status];
    field("confirm-note").textContent = status === "completed"
      ? "请先核实该账号已实际到账。确认后订单将结束，此操作无法撤回。"
      : "确认后，用户即可在订单查询中看到新状态。";
    field("commit").textContent = status === "completed" ? "已核实到账，确认完成" : "确认更新";
    feedback("update-feedback");
    field("confirm-dialog").showModal();
    field("cancel").focus();
  }

  function clearCredential() {
    credentialRequest++;
    clearTimeout(credentialTimer);
    credentialTimer = undefined;
    field("credential-value").value = "";
    field("credential-copy").disabled = true;
    for (const id of ["credential-id", "credential-email", "credential-expiry"]) field(id).textContent = "";
    feedback("credential-feedback");
  }

  async function openCredential(order) {
    clearCredential();
    const request = credentialRequest;
    const session = generation;
    const dialog = field("credential-dialog");
    field("credential-id").textContent = order.id;
    field("credential-email").textContent = order.email;
    field("credential-expiry").textContent = "正在读取";
    feedback("credential-feedback", "正在读取本次订单的登录凭据…");
    dialog.showModal();
    field("credential-close").focus();
    try {
      const data = await post("credential", { id: order.id });
      if (request !== credentialRequest || session !== generation || !dialog.open) return;
      const expiresAt = new Date(data.expiresAt);
      const remaining = expiresAt.getTime() - Date.now();
      if (typeof data.accessToken !== "string" || !data.accessToken || !Number.isFinite(remaining) || remaining <= 0) {
        throw new Error("凭据已不可用，请刷新订单状态。");
      }
      field("credential-value").value = data.accessToken;
      field("credential-expiry").textContent = dateFormat.format(expiresAt);
      field("credential-copy").disabled = false;
      feedback("credential-feedback");
      credentialTimer = setTimeout(() => {
        clearCredential();
        dialog.close();
        feedback("orders-feedback", "登录凭据窗口已自动关闭并清空。");
      }, Math.min(60_000, remaining));
    } catch (error) {
      if (request !== credentialRequest || session !== generation || !dialog.open) return;
      field("credential-expiry").textContent = "暂不可用";
      feedback("credential-feedback", errorText(error), true);
    }
  }

  function render(data) {
    const rows = document.createDocumentFragment();
    for (const order of data.orders) {
      const row = document.createElement("tr");
      detail(cell(row, order.id, "order-id"), order.email);
      detail(cell(row, order.plan), dateFormat.format(new Date(order.createdAt)));
      cell(row, names[order.status] || "未知", "pill " + order.status);
      const actionCell = document.createElement("td");
      const list = document.createElement("div");
      list.className = "actions";
      for (const status of destinations[order.status] || []) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "row-action";
        button.textContent = actions[status];
        button.addEventListener("click", () => openConfirmation(order, status));
        list.append(button);
      }
      if (order.hasCredential && ["pending", "processing"].includes(order.status)) {
        const credentialButton = document.createElement("button");
        credentialButton.type = "button";
        credentialButton.className = "row-action";
        credentialButton.textContent = "查看登录凭据";
        credentialButton.addEventListener("click", () => openCredential(order));
        list.append(credentialButton);
      }
      if (!list.children.length) list.textContent = "—";
      actionCell.append(list);
      row.append(actionCell);
      rows.append(row);
    }
    field("orders").replaceChildren(rows);
    field("empty").hidden = data.orders.length !== 0;
    nextCursor = data.nextCursor || null;
    field("page-count").textContent = "第 " + cursors.length + " 页";
  }

  function pager(loading = false) {
    field("reload").disabled = loading;
    field("previous").disabled = loading || cursors.length <= 1;
    field("next").disabled = loading || !nextCursor;
  }

  async function loadOrders(proposed = cursors, success = "") {
    const request = ++loadId;
    const payload = { limit: 20 };
    const filter = field("filter").value;
    if (filter) payload.status = filter;
    if (proposed.at(-1)) payload.cursor = proposed.at(-1);
    pager(true);
    field("orders").replaceChildren();
    field("empty").hidden = true;
    field("page-count").textContent = "";
    feedback("orders-feedback", "正在读取订单…");
    try {
      const data = await post("orders", payload);
      if (request !== loadId) return;
      cursors = proposed;
      render(data);
      feedback("orders-feedback", success);
    } catch (error) {
      if (request !== loadId) return;
      cursors = [null];
      nextCursor = null;
      feedback("orders-feedback", success + errorText(error), true);
    } finally {
      if (request === loadId) pager();
    }
  }

  field("login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const key = field("access-key").value.trim();
    if (!key) return feedback("login-feedback", "请输入运营密钥。", true);
    const attempt = ++generation;
    field("login").disabled = true;
    feedback("login-feedback", "正在验证运营密钥…");
    try {
      const data = await post("orders", { limit: 20 }, key);
      if (attempt !== generation) return;
      if (!Array.isArray(data.orders)) throw new Error("订单服务响应异常。");
      bearer = key;
      field("access-key").value = "";
      render(data);
      pager();
      field("workspace").hidden = false;
      field("logout").hidden = false;
      field("login-panel").hidden = true;
      field("plan").focus();
    } catch (error) {
      if (attempt === generation) feedback("login-feedback", errorText(error), true);
    } finally {
      if (attempt === generation) field("login").disabled = false;
    }
  });

  field("logout").addEventListener("click", () => clearSession());
  field("filter").addEventListener("change", () => loadOrders([null]));
  field("reload").addEventListener("click", () => loadOrders());
  field("next").addEventListener("click", () => nextCursor && loadOrders([...cursors, nextCursor]));
  field("previous").addEventListener("click", () => cursors.length > 1 && loadOrders(cursors.slice(0, -1)));

  field("issue-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (field("issue").disabled) return;
    if (field("codes").value && !window.confirm("新卡密将替换上次结果。确认已保存上次生成的卡密？")) return;
    const current = generation;
    field("issue").disabled = true;
    feedback("issue-feedback", "正在生成卡密…");
    try {
      const data = await post("vouchers", { plan: field("plan").value, count: Number(field("count").value) });
      if (current !== generation) return;
      field("codes").value = data.codes.join("\n");
      field("codes-panel").hidden = false;
      feedback("issue-feedback", "已生成 " + data.codes.length + " 张 " + data.plan + " 卡密。");
    } catch (error) {
      if (current === generation) feedback("issue-feedback", errorText(error), true);
    } finally {
      if (current === generation) field("issue").disabled = false;
    }
  });

  field("copy").addEventListener("click", async () => {
    const current = generation;
    try {
      await navigator.clipboard.writeText(field("codes").value);
      if (current === generation) feedback("issue-feedback", "卡密已复制。");
    } catch {
      if (current !== generation) return;
      field("codes").select();
      feedback("issue-feedback", "已选中全部卡密，请使用系统复制功能。");
    }
  });

  field("cancel").addEventListener("click", () => field("confirm-dialog").close());
  field("credential-close").addEventListener("click", () => {
    clearCredential();
    field("credential-dialog").close();
  });
  field("credential-dialog").addEventListener("close", clearCredential);
  field("credential-dialog").addEventListener("cancel", clearCredential);
  field("credential-copy").addEventListener("click", async () => {
    if (field("credential-copy").disabled || !field("credential-value").value) return;
    const request = credentialRequest;
    try {
      await navigator.clipboard.writeText(field("credential-value").value);
      if (request === credentialRequest) feedback("credential-feedback", "凭据已复制，请仅用于处理此订单。");
    } catch {
      if (request !== credentialRequest) return;
      field("credential-value").select();
      feedback("credential-feedback", "已选中凭据，请使用系统复制功能。");
    }
  });
  field("confirm-dialog").addEventListener("cancel", (event) => { if (saving) event.preventDefault(); });
  field("confirm-dialog").addEventListener("close", () => {
    selection = null;
    for (const id of ["confirm-id", "confirm-email", "confirm-plan", "confirm-status"]) field(id).textContent = "";
  });
  field("commit").addEventListener("click", async () => {
    if (saving || !selection) return;
    const current = generation;
    const { order, status } = selection;
    saving = true;
    field("commit").disabled = true;
    field("cancel").disabled = true;
    feedback("update-feedback", "正在更新订单…");
    try {
      await post("update", { id: order.id, status });
      if (current !== generation) return;
      field("confirm-dialog").close();
      await loadOrders([null], "已更新订单 " + order.id + "。");
    } catch (error) {
      if (current === generation) feedback("update-feedback", errorText(error), true);
    } finally {
      if (current === generation) {
        saving = false;
        field("commit").disabled = false;
        field("cancel").disabled = false;
      }
    }
  });
  window.addEventListener("pagehide", () => clearSession());
})();
