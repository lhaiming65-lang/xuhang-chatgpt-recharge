(() => {
  "use strict";
  const field = (id) => document.getElementById(id);
  const supplierMode = document.body.dataset.role === "supplier";
  const names = { pending: "待处理", processing: "处理中", completed: "已完成", failed: "失败" };
  const methodNames = { session: "Session 充值", account: "上号充值" };
  const actions = { pending: "重新排队", processing: "开始处理", completed: "标记完成", failed: "标记失败" };
  const destinations = {
    pending: ["processing", "completed", "failed"],
    processing: ["completed", "failed"],
    completed: [],
    failed: ["pending"]
  };
  const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });
  let refreshMs = 5000;
  let bearer = "";
  let generation = 0;
  let loadId = 0;
  let cursors = [null];
  let nextCursor = null;
  let ordersPageSize = 20;
  let selection = null;
  let saving = false;
  let credentialRequest = 0;
  let credentialTimer;
  let totpTimer;
  let orderScope = supplierMode ? "mine" : "all";
  let refreshTimer;
  let ordersLoading = false;
  let orderFingerprint = "";
  let evidenceOrder;
  let manualSuccessMode=false;
  let evidenceUrl;
  let pendingEvidenceFile;
  let pendingEvidenceUrl;
  let evidenceRequest = 0;
  let evidenceBusy = false;
  let resetSupplier;
  let suppliers = [];
  let assigningOrder;
  let permissionSupplier;

  function feedback(id, message = "", error = false) {
    const target = field(id);
    target.textContent = message;
    target.classList.toggle("error", error);
  }

  function clearSession(message = "") {
    generation++;
    loadId++;
    clearTimeout(refreshTimer);
    orderFingerprint = "";
    bearer = "";
    selection = null;
    saving = false;
    clearCredential();
    if (field("credential-dialog").open) field("credential-dialog").close();
    if (field("confirm-dialog").open) field("confirm-dialog").close();
    field("login-form").reset();
    field("username").value = "";
    field("access-key").value = "";
    if (!supplierMode) {
  field("admin-password-form")?.reset();
      field("issue-form").reset();
      field("codes").value = "";
      field("codes-summary").textContent = "";
      field("codes-panel").hidden = true;
      field("inventory-rows")?.replaceChildren();
      if(field("inventory-search"))field("inventory-search").value="";
      field("supplier-create-form").reset();
      field("suppliers").replaceChildren();
      field("settlement-dialog")?.close();
      field("supplier-reset-dialog").close();
      field("assign-dialog").close(); suppliers = [];
    }
    closeEvidence();
    field("orders").replaceChildren();
    field("filter").value = "";
    field("method-filter").value = "";
    cursors = [null];
    nextCursor = null;
    for (const id of ["login", "issue", "commit", "cancel"]) if (field(id)) field(id).disabled = false;
    field("logout").hidden = true;
    field("workspace").hidden = true;
    field("login-panel").hidden = false;
    if (!supplierMode) feedback("issue-feedback");
    feedback("orders-feedback");
    feedback("login-feedback", message, Boolean(message));
    field("username").focus();
  }

  async function post(path, payload, token = bearer) {
    const response = await fetch("/api/admin/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(payload),
      cache: "no-store",
      redirect: "error",
      credentials: "same-origin",
      signal: AbortSignal.timeout(20000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401 && bearer && bearer === token) clearSession("登录会话已失效，请重新登录。");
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
      ? order.rechargeMethod === "session" ? "提交后将核验该账号的会员状态，核验通过后订单才会完成。" : "请核实账号已实际到账，并确认已上传充值截图。"
      : "确认后，用户即可在订单查询中看到新状态。";
    field("commit").textContent = status === "completed" ? "提交充值结果" : "确认更新";
    feedback("update-feedback");
    field("confirm-dialog").showModal();
    field("cancel").focus();
  }

  function clearCredential() {
    credentialRequest++;
    clearTimeout(credentialTimer);
    clearInterval(totpTimer);
    field("credential-totp").textContent = "—";
    field("totp-countdown").textContent = "";
    field("totp-copy").disabled = true;
    credentialTimer = undefined;
    for (const id of ["credential-value", "credential-account-email", "credential-password", "credential-two-factor"]) field(id).value = "";
    for (const id of ["credential-copy", "credential-email-copy", "credential-password-copy", "credential-two-factor-copy", "credential-password-reveal", "credential-two-factor-reveal"]) field(id).disabled = true;
    for (const [id, label] of [["credential-password", "密码"], ["credential-two-factor", "密钥"]]) {
      field(id).type = "password";
      field(id + "-reveal").textContent = "显示" + label;
      field(id + "-reveal").setAttribute("aria-pressed", "false");
    }
    field("credential-session-fields").hidden = true;
    field("credential-account-fields").hidden = true;
    field("credential-copy").hidden = true;
    for (const id of ["credential-id", "credential-method", "credential-email", "credential-expiry"]) field(id).textContent = "";
    feedback("credential-feedback");
  }

  async function openCredential(order) {
    clearCredential();
    const request = credentialRequest;
    const session = generation;
    const dialog = field("credential-dialog");
    field("credential-id").textContent = order.id;
    field("credential-method").textContent = methodNames[order.rechargeMethod || "session"] || "未知";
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
      const method = data.rechargeMethod || "session";
      const values = method === "account" ? [data.email, data.password, data.twoFactorSecret] : [data.accessToken];
      if (!Object.hasOwn(methodNames, method) || method !== (order.rechargeMethod || "session") ||
          values.some(value => typeof value !== "string" || !value) || !Number.isFinite(remaining) || remaining <= 0) {
        throw new Error("凭据已不可用，请刷新订单状态。");
      }
      if (method === "account") {
        field("credential-account-email").value = data.email;
        field("credential-password").value = data.password;
        field("credential-two-factor").value = data.twoFactorSecret;
        field("credential-account-fields").hidden = false;
        for (const id of ["credential-email-copy", "credential-password-copy", "credential-two-factor-copy", "credential-password-reveal", "credential-two-factor-reveal"]) field(id).disabled = false;
        startTotp(data.twoFactorSecret, request);
      } else {
        field("credential-value").value = data.sessionInfo || data.accessToken;
        field("credential-session-fields").hidden = false;
        field("credential-copy").hidden = false;
        field("credential-copy").disabled = false;
      }
      field("credential-expiry").textContent = dateFormat.format(expiresAt);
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
      const planCell = cell(row, order.plan);
      detail(planCell, methodNames[order.rechargeMethod || "session"] || "未知充值方式");
      detail(planCell, dateFormat.format(new Date(order.createdAt)));
      const statusLabel = order.deliveryStatus === "verifying" ? "核验中" : order.deliveryStatus === "verification_failed" ? "核验未通过" : names[order.status] || "未知";
      const statusCell = cell(row, statusLabel, "pill " + order.status);
      if(order.status==="completed")detail(statusCell,order.customerConfirmedAt?"客户已确认":"待客户确认");
      if (order.supplierId) detail(statusCell, suppliers.find(item => item.id === order.supplierId)?.name || "已领取");
      if (order.verificationMessage) detail(statusCell, order.verificationMessage);
      if (order.baselineMessage && !order.baselineReady) detail(statusCell, order.baselineMessage);
      const actionCell = document.createElement("td");
      const list = document.createElement("div");
      list.className = "actions";
      const canManage = !supplierMode || order.canManage;
      if (supplierMode && order.status === "pending" && !order.supplierId) {
        const claim = document.createElement("button");
        claim.type = "button"; claim.className = "row-action"; claim.textContent = "领取订单";
        claim.addEventListener("click", () => claimOrder(order, claim));
        list.append(claim);
      }
      if (!supplierMode && order.status !== "completed" && order.deliveryStatus !== "verifying") {
        const assign = document.createElement("button"); assign.type = "button"; assign.className = "row-action"; assign.textContent = order.supplierId ? "重新指派" : "指派订单";
        assign.addEventListener("click", () => openAssignment(order)); list.append(assign);
      }
      for (const status of canManage ? destinations[order.status] || [] : []) {
        if (status === "completed" || order.deliveryStatus === "verifying") continue;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "row-action";
        button.textContent = actions[status];
        button.addEventListener("click", () => openConfirmation(order, status));
        list.append(button);
      }
      const needsBaseline = order.rechargeMethod === "session" && !order.baselineReady;
      if (canManage && needsBaseline && ["pending", "processing"].includes(order.status)) {
        const baseline = document.createElement("button"); baseline.type = "button"; baseline.className = "row-action";
        baseline.textContent = order.baselineMessage ? "重试充值前核对" : "充值前核对";
        baseline.addEventListener("click", async () => {
          baseline.disabled = true; const session = generation;
          try {
            const result = await post("baseline", {id:order.id});
            if (session === generation) await loadOrders([null],result.order?.baselineReady ? "充值前核对已完成，可提交充值结果。" : result.order?.baselineMessage || "充值前核对尚未完成，请重试。");
          } catch(error) { if (session === generation) feedback("orders-feedback",errorText(error),true); }
          finally { baseline.disabled = false; }
        }); list.append(baseline);
      }
      if (canManage && order.hasCredential && ["pending", "processing"].includes(order.status)) {
        const credentialButton = document.createElement("button");
        credentialButton.type = "button";
        credentialButton.className = "row-action";
        credentialButton.textContent = order.rechargeMethod === "session" ? "查看 Session" : "查看登录凭据";
        credentialButton.addEventListener("click", () => openCredential(order));
        list.append(credentialButton);
      }
      if (canManage && !needsBaseline && ["processing", "pending"].includes(order.status) && order.deliveryStatus !== "verifying") {
        const complete = document.createElement("button");
        complete.type = "button"; complete.className = "row-action";
        complete.textContent = order.deliveryStatus === "verification_failed" ? "重新核验" : "提交充值结果";
        complete.addEventListener("click", () => openEvidence(order, true)); list.append(complete);
      }
      if(canManage && ["pending","processing"].includes(order.status) && order.deliveryStatus!=="verifying"){
        const success=document.createElement("button");success.type="button";success.className="row-action";success.textContent="充值成功";success.addEventListener("click",()=>openEvidence(order,true,true));list.append(success);
      }
      if (canManage && order.hasEvidence) {
        const evidence = document.createElement("button");
        evidence.type = "button"; evidence.className = "row-action"; evidence.textContent = "查看截图";
        evidence.addEventListener("click", () => openEvidence(order, false)); list.append(evidence);
      }
      if (!list.children.length) list.textContent = "—";
      for(const button of list.querySelectorAll?.("button")||[])button.dataset.bulkAction=button.textContent;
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
    if(field("orders-page-size"))field("orders-page-size").disabled=loading;
    field("filter").disabled = loading;
    field("method-filter").disabled = loading;
    for (const button of document.querySelectorAll("[data-scope]")) button.disabled = loading;
    field("previous").disabled = loading || cursors.length <= 1;
    field("next").disabled = loading || !nextCursor;
  }

  function updateMetrics(counts = {}) {
    for (const name of ["queue", "mine", "processing", "completed"]) field("metric-" + name).textContent = counts[name === "mine" && !supplierMode ? "total" : name] ?? "—";
  }

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    if (!refreshMs) return;
    refreshTimer = setTimeout(async () => {
      if (!bearer) return;
      if (!document.hidden) await loadOrders(cursors, "", true);
      if (bearer) scheduleRefresh();
    }, refreshMs);
  }

  async function claimOrder(order, button) {
    button.disabled = true;
    const session = generation;
    try {
      const result = await post("claim", {id:order.id});
      if (session !== generation) return;
      const claimed = result.order;
      if (claimed?.rechargeMethod === "session") {
        const opening = openCredential(claimed);
        if (!claimed.baselineReady) checkClaimedSessionBaseline(claimed, session);
        await loadOrders([null], "已领取订单，可在弹窗查看 Session。充值前核对单独进行。");
        await opening;
      } else await loadOrders([null], "已领取订单，可开始处理。");
    } catch (error) {
      if (session === generation) feedback("orders-feedback", errorText(error), true);
    } finally { button.disabled = false; }
  }

  async function checkClaimedSessionBaseline(order, session) {
    try {
      const result = await post("baseline", { id: order.id });
      if (session !== generation) return;
      await loadOrders(cursors, "", true);
      if (session !== generation) return;
      feedback("orders-feedback", result.order?.baselineReady
        ? "充值前核对已完成，可提交充值结果。"
        : result.order?.baselineMessage || "充值前核对尚未完成，可继续查看 Session 并稍后重试核对。");
    } catch (error) {
      if (session === generation) feedback("orders-feedback", "充值前核对未完成：" + errorText(error) + " 可继续查看 Session。", true);
    }
  }

  async function totpCode(secret, time = Date.now()) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let buffer = 0, bits = 0;
    const bytes = [];
    for (const character of secret.toUpperCase().replace(/[\s=-]/g, "")) {
      const value = alphabet.indexOf(character);
      if (value < 0) throw new Error("2FA 密钥格式有误");
      buffer = (buffer << 5) | value; bits += 5;
      if (bits >= 8) { bits -= 8; bytes.push((buffer >>> bits) & 255); }
    }
    const key = await crypto.subtle.importKey("raw", new Uint8Array(bytes), {name:"HMAC",hash:"SHA-1"}, false, ["sign"]);
    const counter = new ArrayBuffer(8);
    new DataView(counter).setBigUint64(0, BigInt(Math.floor(time / 30000)));
    const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, counter));
    const offset = digest[digest.length - 1] & 15;
    const value = ((digest[offset] & 127) << 24) | (digest[offset+1] << 16) | (digest[offset+2] << 8) | digest[offset+3];
    return String(value % 1000000).padStart(6, "0");
  }

  function startTotp(secret, request) {
    let calculating = false;
    async function tick() {
      if (calculating || request !== credentialRequest || !field("credential-dialog").open) return;
      if (document.hidden) { field("credential-totp").textContent = "—"; field("totp-copy").disabled = true; return; }
      calculating = true;
      try {
        const code = await totpCode(secret);
        if (request !== credentialRequest || !field("credential-dialog").open) return;
        field("credential-totp").textContent = code;
        field("totp-countdown").textContent = (30 - Math.floor(Date.now()/1000) % 30) + " 秒后更新";
        field("totp-copy").disabled = false;
      } catch { if (request === credentialRequest) field("totp-countdown").textContent = "无法生成验证码"; }
      finally { calculating = false; }
    }
    tick(); totpTimer = setInterval(tick, 1000);
  }

  function setEvidenceBusy(busy) {
    evidenceBusy = busy;
    for (const id of ["evidence-upload", "evidence-close", "evidence-complete", "evidence-file", "evidence-clear"]) field(id).disabled = busy;
    field("evidence-paste-zone").setAttribute("aria-disabled", String(busy));
  }

  function clearPendingEvidence(resetInput = true) {
    pendingEvidenceFile = null;
    if (pendingEvidenceUrl) URL.revokeObjectURL(pendingEvidenceUrl);
    pendingEvidenceUrl = null;
    field("evidence-selected-image").removeAttribute("src");
    field("evidence-selected").hidden = true;
    field("evidence-selected-name").textContent = "";
    if (resetInput) field("evidence-file").value = "";
  }

  function selectEvidenceFile(file, pasted = false) {
    if (!evidenceOrder || !field("evidence-dialog").open || field("evidence-form").hidden || evidenceBusy) return;
    if (!file || !["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size === 0 || file.size > 5*1024*1024) {
      field("evidence-file").value = "";
      feedback("evidence-feedback", "请选择或粘贴 5 MB 以内的 PNG、JPEG 或 WebP 图片。" + (pendingEvidenceFile ? "已保留上一张待保存截图。" : ""), true);
      return;
    }
    evidenceRequest++;
    clearPendingEvidence(pasted);
    pendingEvidenceFile = file;
    pendingEvidenceUrl = URL.createObjectURL(file);
    field("evidence-selected-image").src = pendingEvidenceUrl;
    field("evidence-selected-name").textContent = (pasted ? "已粘贴截图" : file.name || "已选择截图") + " · " + Math.max(1, Math.round(file.size / 1024)) + " KB · 待保存";
    field("evidence-selected").hidden = false;
    feedback("evidence-feedback", "图片已准备好，请点击「保存充值截图」。");
  }

  function closeEvidence() {
    evidenceRequest++;
    evidenceOrder = null;
    clearPendingEvidence();
    setEvidenceBusy(false);
    if (evidenceUrl) URL.revokeObjectURL(evidenceUrl);
    evidenceUrl = null;
    field("evidence-image").removeAttribute("src");
    field("evidence-existing").hidden = true;
    field("evidence-form").reset();
    if (field("evidence-dialog").open) field("evidence-dialog").close();
  }

  async function evidenceFetch(order, options = {}) {
    const response = await fetch("/api/admin/evidence?id=" + encodeURIComponent(order.id), {
      ...options, headers:{...options.headers,Authorization:"Bearer " + bearer}, cache:"no-store",redirect:"error",signal:AbortSignal.timeout(30000)
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || "无法读取充值截图");
    }
    return response;
  }

  async function showEvidenceImage(order, request) {
    const response = await evidenceFetch(order);
    const blob = await response.blob();
    if (request !== evidenceRequest || !field("evidence-dialog").open) return;
    if (evidenceUrl) URL.revokeObjectURL(evidenceUrl);
    evidenceUrl = URL.createObjectURL(blob);
    field("evidence-image").src = evidenceUrl;
    field("evidence-existing").hidden = false;
  }

  async function openEvidence(order, editable, manual=false) {
    manualSuccessMode=manual;
    closeEvidence();
    evidenceOrder = order;
    const request = evidenceRequest;
    field("evidence-order").textContent = order.id + " · " + order.email;
    field("evidence-form").hidden = !editable;
    field("evidence-complete").hidden = !editable;
    field("evidence-complete").disabled = false;
    field("evidence-complete").textContent = manual ? "确认充值成功" : order.rechargeMethod === "session" ? "提交并核验会员" : "确认充值完成";
    feedback("evidence-feedback", order.rechargeMethod === "session" && editable ? "Session 订单将核验会员状态，截图可选。" : "");
    field("evidence-dialog").showModal();
    if (editable) field("evidence-paste-zone").focus();
    if (order.hasEvidence) {
      try { await showEvidenceImage(order, request); }
      catch (error) { if (request === evidenceRequest) feedback("evidence-feedback", errorText(error), true); }
    }
  }

  async function loadSuppliers() {
    const session = generation;
    try {
      const data = await post("suppliers", {action:"list"});
      if (session !== generation) return;
      suppliers = data.suppliers;
      const rows = document.createDocumentFragment();
      for (const supplier of data.suppliers) {
        const row = document.createElement("tr");
        row.dataset.supplierId=supplier.id;row.dataset.supplierDisabled=String(supplier.disabled);
        cell(row, supplier.name); cell(row, supplier.username); cell(row, supplier.disabled ? "已禁用" : "可登录");
        const actionCell = cell(row, "");
        const reset = document.createElement("button"); reset.type = "button"; reset.className = "row-action"; reset.textContent = "重置密码";
        reset.addEventListener("click", () => {
          resetSupplier = supplier; field("supplier-reset-name").textContent = supplier.name + " · " + supplier.username;
          field("supplier-reset-form").reset(); feedback("supplier-reset-feedback"); field("supplier-reset-dialog").showModal();
        });
        const toggle = document.createElement("button"); toggle.type = "button"; toggle.className = "row-action"; toggle.textContent = supplier.disabled ? "启用账户" : "禁用账户";
        toggle.addEventListener("click", async () => {
          if (!window.confirm("确认" + (supplier.disabled ? "启用" : "禁用") + "供应商“" + supplier.name + "”？")) return;
          toggle.disabled = true;
          try { await post("suppliers", {action:supplier.disabled ? "enable" : "disable",id:supplier.id}); if (session === generation) await loadSuppliers(); }
          catch (error) { if (session === generation) feedback("suppliers-feedback",errorText(error),true); }
          finally { toggle.disabled = false; }
        });
        const actions = document.createElement("div"); actions.className = "actions"; const permissions=document.createElement("button");permissions.type="button";permissions.className="row-action";permissions.textContent="订单授权";
        detail(row.children[2],supplier.orderTypes?.length ? supplier.orderTypes.join("、").replaceAll("session:","Session / ").replaceAll("account:","上号 / ") : "未授权订单类型");
        permissions.addEventListener("click",()=>{
          permissionSupplier=supplier;field("permissions-name").textContent=supplier.name;field("permission-options").replaceChildren();
          for(const method of ["session","account"]) for(const plan of ["ChatGPT Plus","ChatGPT Pro"]) {
            const label=document.createElement("label"),input=document.createElement("input");input.type="checkbox";input.value=method+":"+plan;input.checked=(supplier.orderTypes||[]).includes(input.value);label.append(input,document.createTextNode(" "+methodNames[method]+" / "+plan));field("permission-options").append(label);
          }
          feedback("permissions-feedback");field("permissions-dialog").showModal();
        });
        const settlement=document.createElement("button");settlement.type="button";settlement.className="row-action";settlement.textContent="结算配置";
        settlement.addEventListener("click",()=>openSettlement(supplier));
        actions.append(reset,toggle,permissions,settlement);
        for(const button of [reset,toggle,permissions,settlement])button.dataset.bulkAction=button.textContent; actionCell.append(actions); rows.append(row);
      }
      field("suppliers").replaceChildren(rows);
    } catch (error) { if (session === generation) feedback("suppliers-feedback", errorText(error), true); }
  }

  async function openAssignment(order) {
    await loadSuppliers();
    if (!bearer) return;
    assigningOrder = order;
    field("assign-order").textContent = order.id + " · " + order.email;
    const select = field("assign-supplier"); select.replaceChildren();
    const empty = document.createElement("option"); empty.value = ""; empty.textContent = "退回待领取队列"; select.append(empty);
    for (const supplier of suppliers.filter(item => !item.disabled && (item.orderTypes||[]).includes((order.rechargeMethod||"session")+":"+order.plan))) {
      const option = document.createElement("option"); option.value = supplier.id; option.textContent = supplier.name + "（" + supplier.username + "）"; select.append(option);
    }
    select.value = suppliers.some(item => item.id === order.supplierId && !item.disabled) ? order.supplierId : "";
    feedback("assign-feedback"); field("assign-dialog").showModal();
  }

  async function loadOrders(proposed = cursors, success = "", quiet = false) {
    if (ordersLoading || !bearer) return;
    ordersLoading = true;
    const request = ++loadId;
    const payload = { limit: ordersPageSize, scope: orderScope };
    const filter = field("filter").value;
    if (filter) payload.status = filter;
    const method = field("method-filter").value;
    if (method) payload.rechargeMethod = method;
    if (proposed.at(-1)) payload.cursor = proposed.at(-1);
    pager(true);
    if (!quiet) feedback("orders-feedback", "正在读取订单…");
    try {
      const data = await post("orders", payload);
      if (request !== loadId) return;
      cursors = proposed;
      const fingerprint = JSON.stringify(data.orders);
      if (fingerprint !== orderFingerprint && (!quiet || !field("orders").contains(document.activeElement))) {
        render(data); orderFingerprint = fingerprint;
      }
      updateMetrics(data.counts);
      field("sync-state").textContent = "已同步 " + new Date().toLocaleTimeString("zh-CN");
      if (!quiet) feedback("orders-feedback", success);
    } catch (error) {
      if (request !== loadId) return;
      cursors = [null];
      nextCursor = null;
      if (!quiet) feedback("orders-feedback", success + errorText(error), true);
      field("sync-state").textContent = "同步失败，将自动重试";
    } finally {
      ordersLoading = false;
      if (request === loadId) pager();
    }
  }

  for(const id of ["access-key","admin-current-password","admin-new-password","admin-confirm-password"]){
    const input=field(id),button=field(id+"-toggle");if(!input||!button)continue;
    const hide=()=>{input.type="password";button.textContent="显示密码";button.setAttribute("aria-pressed","false");};
    button.addEventListener("click",()=>{const show=input.type==="password";input.type=show?"text":"password";button.textContent=show?"隐藏密码":"显示密码";button.setAttribute("aria-pressed",String(show));});
    for(const formId of ["login-form","admin-password-form"]){field(formId)?.addEventListener("reset",hide);field(formId)?.addEventListener("submit",hide);}
    window.addEventListener("pagehide",hide);
  }
  field("login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const username = field("username").value.trim();
    const password = field("access-key").value;
    if (!username || !password) return feedback("login-feedback", "请输入用户名和密码。", true);
    const attempt = ++generation;
    const expectedRole = supplierMode ? "supplier" : "root";
    let token = "";
    field("login").disabled = true;
    feedback("login-feedback", "正在登录…");
    try {
      const response = await fetch(supplierMode ? "/api/supplier/login" : "/api/admin/login", {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({username,password}), cache:"no-store", redirect:"error",
        credentials:"same-origin", signal:AbortSignal.timeout(20000)
      });
      const login = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(login.error || "登录失败，请核对用户名和密码。");
      if (typeof login.token !== "string" || !login.token) throw new Error("登录服务响应异常。");
      token = login.token;
      if (attempt !== generation) return;
      if (login.role !== expectedRole) throw new Error("请使用此入口对应的登录身份。");
      const identity = await post("me", {}, token);
      if (attempt !== generation) return;
      if (identity.role !== expectedRole) throw new Error("请使用此入口对应的登录身份。");
      const data = await post("orders", { limit: ordersPageSize, scope:orderScope }, token);
      if (attempt !== generation) return;
      if (!Array.isArray(data.orders)) throw new Error("订单服务响应异常。");
      if (data.role !== expectedRole) throw new Error("请使用此入口对应的登录身份。");
      bearer = token;
      field("identity").textContent = identity.name || (supplierMode ? "供应商工作台" : "超级管理员");
      render(data);
      orderFingerprint = JSON.stringify(data.orders);
      updateMetrics(data.counts);
      pager();
      field("workspace").hidden = false;
      field("logout").hidden = false;
      field("login-panel").hidden = true;
      if (!supplierMode) { field("issue-method").focus(); loadSuppliers(); window.dispatchEvent(new Event("hashchange")); }
      scheduleRefresh();
    } catch (error) {
      if (attempt === generation) feedback("login-feedback", errorText(error), true);
    } finally {
      if (token && token !== bearer) post("logout", {}, token).catch(() => {});
      if (attempt === generation) {
        field("access-key").value = "";
        field("login").disabled = false;
      }
    }
  });

  field("logout").addEventListener("click", () => { const token = bearer; clearSession(); if (token) post("logout", {}, token).catch(() => {}); });
  field("orders-page-size")?.addEventListener("change",()=>{const size=Number(field("orders-page-size").value);if([1,5,10,15,20,50,100].includes(size)){ordersPageSize=size;nextCursor=null;cursors=[null];loadOrders([null]);}});
  field("filter").addEventListener("change", () => loadOrders([null]));
  field("method-filter").addEventListener("change", () => loadOrders([null]));
  field("reload").addEventListener("click", () => loadOrders());
  field("next").addEventListener("click", () => nextCursor && loadOrders([...cursors, nextCursor]));
  field("previous").addEventListener("click", () => cursors.length > 1 && loadOrders(cursors.slice(0, -1)));
  for (const button of document.querySelectorAll("[data-scope]")) button.addEventListener("click", () => {
    if (ordersLoading) return;
    orderScope = button.dataset.scope; cursors = [null]; orderFingerprint = "";
    for (const item of document.querySelectorAll("[data-scope]")) item.classList.toggle("selected", item === button);
    loadOrders();
  });
  field("totp-copy").addEventListener("click", async () => {
    if (field("totp-copy").disabled || !field("credential-two-factor").value) return;
    const request = credentialRequest;
    try {
      const code = await totpCode(field("credential-two-factor").value);
      if (request !== credentialRequest || !field("credential-dialog").open) return;
      await navigator.clipboard.writeText(code);
      if (request === credentialRequest) feedback("credential-feedback", "动态验证码已复制。");
    }
    catch { if (request === credentialRequest) feedback("credential-feedback", "复制失败，请手动输入当前验证码。", true); }
  });
  field("evidence-close").addEventListener("click", closeEvidence);
  field("evidence-dialog").addEventListener("close", () => { if (!field("evidence-dialog").open) closeEvidence(); });
  field("evidence-dialog").addEventListener("cancel", event => { if (evidenceBusy) event.preventDefault(); });
  field("evidence-file").addEventListener("change", () => {
    const file = field("evidence-file").files[0];
    if (file) selectEvidenceFile(file);
  });
  field("evidence-paste-zone").addEventListener("click", () => field("evidence-paste-zone").focus());
  field("evidence-dialog").addEventListener("paste", event => {
    if (!field("evidence-dialog").open || field("evidence-form").hidden || !evidenceOrder) return;
    const item = [...(event.clipboardData?.items || [])].find(item => item.kind === "file" && item.type.startsWith("image/"));
    const file = item?.getAsFile() || [...(event.clipboardData?.files || [])].find(file => file.type.startsWith("image/"));
    if (!file) return;
    event.preventDefault();
    if (!evidenceBusy) selectEvidenceFile(file, true);
  });
  field("evidence-clear").addEventListener("click", async () => {
    if (evidenceBusy) return;
    clearPendingEvidence();
    feedback("evidence-feedback", "待保存截图已移除，可重新选择或粘贴图片。");
    if (evidenceOrder?.hasEvidence && !evidenceUrl) {
      const request = evidenceRequest;
      try { await showEvidenceImage(evidenceOrder, request); }
      catch (error) { if (request === evidenceRequest) feedback("evidence-feedback", errorText(error), true); }
    }
  });
  field("evidence-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (evidenceBusy || !evidenceOrder) return;
    const file = pendingEvidenceFile;
    if (!file || !["image/png","image/jpeg","image/webp"].includes(file.type) || file.size > 5*1024*1024) {
      feedback("evidence-feedback", "请先选择或粘贴 5 MB 以内的 PNG、JPEG 或 WebP 图片。", true); return;
    }
    const request = evidenceRequest, session = generation, order = evidenceOrder;
    setEvidenceBusy(true);
    feedback("evidence-feedback", "正在保存截图…");
    try {
      await evidenceFetch(order, {method:"POST",headers:{"Content-Type":file.type},body:file});
      if (request !== evidenceRequest || session !== generation) return;
      evidenceOrder.hasEvidence = true;
      if (evidenceUrl) URL.revokeObjectURL(evidenceUrl);
      evidenceUrl = pendingEvidenceUrl;
      pendingEvidenceUrl = null;
      field("evidence-image").src = evidenceUrl;
      field("evidence-existing").hidden = false;
      clearPendingEvidence();
      feedback("evidence-feedback", "截图已保存，可以提交充值结果。");
    } catch (error) { if (request === evidenceRequest && session === generation) feedback("evidence-feedback",errorText(error),true); }
    finally { if (request === evidenceRequest && session === generation) setEvidenceBusy(false); }
  });
  field("evidence-complete").addEventListener("click", async () => {
    if (evidenceBusy || !evidenceOrder) return;
    if (pendingEvidenceFile) {
      feedback("evidence-feedback", "请先保存刚选择或粘贴的截图，再确认充值完成。", true); return;
    }
    if ((manualSuccessMode || evidenceOrder.rechargeMethod === "account") && !evidenceOrder.hasEvidence) {
      feedback("evidence-feedback", "请先上传并保存本次充值截图。",true); return;
    }
    if(manualSuccessMode && !window.confirm("确认已实际充值成功？将根据已保存截图完成订单并计入结算。"))return;
    const request = evidenceRequest, session = generation;
    setEvidenceBusy(true);
    feedback("evidence-feedback", "正在提交充值结果…");
    try {
      const result = await post("update", {id:evidenceOrder.id,status:"completed",manualSuccess:manualSuccessMode});
      if (request !== evidenceRequest || session !== generation) return;
      closeEvidence();
      const message = result.order?.deliveryStatus === "verification_failed" ? "会员核验未通过，请检查订单后重新核验。" : result.order?.status === "completed" ? "订单已完成。" : "已提交，正在核验会员状态。";
      await loadOrders([null], message);
    } catch (error) { if (request === evidenceRequest && session === generation) feedback("evidence-feedback",errorText(error),true); }
    finally { if (request === evidenceRequest && session === generation) setEvidenceBusy(false); }
  });
  let settlementSupplier, settlementRequest=0;
  const money=(cents,currency="CNY")=>(currency==="USD"?"US$":"¥")+(cents/100).toFixed(2);
  function currencySelect(value="CNY"){const select=document.createElement("select");for(const code of ["CNY","USD"]){const option=document.createElement("option");option.value=code;option.textContent=code;select.append(option);}select.value=value;return select;}
  async function openSettlement(supplier) {
    settlementSupplier=supplier;const request=++settlementRequest,session=generation;
    field("settlement-name").textContent=supplier.name+" · 结算配置";
    if(!field("settlement-dialog").open) field("settlement-dialog").showModal();
    for(const id of ["settlement-rates","settlement-days","settlement-records"])field(id).replaceChildren();
    feedback("settlement-feedback","正在读取…");
    try {
      const data=await post("settlements",{action:"list",supplierId:supplier.id});
      if(request!==settlementRequest||session!==generation||!field("settlement-dialog").open)return;
      feedback("settlement-feedback");
      for(const method of ["session","account"]) for(const plan of ["ChatGPT Plus","ChatGPT Pro"]) {
        const type=method+":"+plan,form=document.createElement("form"),label=document.createElement("label"),input=document.createElement("input"),button=document.createElement("button");
        label.textContent=methodNames[method]+" / "+plan+" 单笔结算价";input.type="number";input.min="0";input.max="1000000";input.step="0.01";input.required=true;input.placeholder="未配置";const rate=data.rates.find(r=>r.order_type===type);if(rate)input.value=(rate.amount_cents/100).toFixed(2);const currency=currencySelect(rate?.currency);label.append(input);form.append(currency);button.type="submit";button.className="secondary";button.textContent="保存单价";form.append(label,button);
        form.addEventListener("submit",async event=>{event.preventDefault();button.disabled=true;try{await post("settlements",{action:"rate",supplierId:supplier.id,orderType:type,amount:input.value,currency:currency.value});if(session===generation)feedback("settlement-feedback","单价已保存，仅用于之后完成的订单。");}catch(error){if(session===generation)feedback("settlement-feedback",errorText(error),true);}finally{button.disabled=false;}});field("settlement-rates").append(form);
      }
      for(const day of data.days){const row=document.createElement("tr");cell(row,day.business_day+" / "+day.currency);cell(row,day.total+" / "+day.unpriced);cell(row,money(day.earned,day.currency));cell(row,money(day.paid,day.currency));cell(row,money(day.due,day.currency));const action=cell(row,"");if(day.due>0){const input=document.createElement("input"),button=document.createElement("button");input.placeholder="外部付款流水号";input.maxLength=200;button.type="button";button.textContent="登记已付款";button.className="secondary";button.addEventListener("click",async()=>{if(!input.value.trim()){feedback("settlement-feedback","请填写外部付款流水号。",true);return;}if(!window.confirm("确认已支付 "+day.business_day+" 的待付金额 "+money(day.due,day.currency)+"？"))return;button.disabled=true;try{await post("settlements",{action:"pay",supplierId:supplier.id,day:day.business_day,expectedDue:day.due,currency:day.currency,reference:input.value});if(session===generation)await openSettlement(supplier);}catch(error){if(session===generation)feedback("settlement-feedback",errorText(error),true);}finally{button.disabled=false;}});action.append(input,button);}field("settlement-days").append(row);}
      if(!data.days.length){const row=document.createElement("tr");cell(row,"暂无已完成订单");field("settlement-days").append(row);}
      for(const record of data.records){const row=document.createElement("tr");cell(row,record.order_id);cell(row,record.order_type);cell(row,record.business_day);cell(row,record.amount_cents===null?"待定价":money(record.amount_cents,record.currency));cell(row,record.paid_at?record.payment_reference+" · "+dateFormat.format(new Date(record.paid_at)):"未付款");field("settlement-records").append(row);}
    }catch(error){if(session===generation)feedback("settlement-feedback",errorText(error),true);}
  }
  field("settlement-close")?.addEventListener("click",()=>{settlementRequest++;field("settlement-dialog").close();});
      async function loadPricing(){if(!bearer)return;const session=generation;feedback("pricing-feedback","正在加载价格配置…");try{const data=await post("pricing",{action:"list"});if(session!==generation)return;feedback("pricing-feedback");field("pricing-forms").replaceChildren();for(const method of ["session","account"])for(const plan of ["ChatGPT Plus","ChatGPT Pro"]){const type=method+":"+plan,rate=data.pricing.find(r=>r.order_type===type),form=document.createElement("form"),title=document.createElement("h4");title.textContent=methodNames[method]+" / "+plan;form.append(title);const currency=currencySelect(rate?.currency);form.append(currency);const inputs=[];for(const [name,value]of [["单笔销售价格",rate?.sale_cents],["其他单笔成本",rate?.extra_cost_cents]]){const label=document.createElement("label"),input=document.createElement("input");label.textContent=name;input.type="number";input.min="0";input.max="1000000";input.step="0.01";input.required=true;input.placeholder="未配置";if(value!==undefined)input.value=(value/100).toFixed(2);label.append(input);form.append(label);inputs.push(input);}const button=document.createElement("button");button.type="submit";button.className="secondary";button.textContent="保存价格配置";form.append(button);form.addEventListener("submit",async event=>{event.preventDefault();button.disabled=true;try{await post("pricing",{action:"save",orderType:type,sale:inputs[0].value,extraCost:inputs[1].value,currency:currency.value});if(session===generation)feedback("pricing-feedback","配置已保存，仅影响之后完成的订单。");}catch(error){if(session===generation)feedback("pricing-feedback",errorText(error),true);}finally{button.disabled=false;}});field("pricing-forms").append(form);}}catch(error){if(session===generation)feedback("pricing-feedback",errorText(error),true);}}
  field("pricing-load")?.addEventListener("click",loadPricing);
  field("admin-password-form")?.addEventListener("submit",async event=>{
    event.preventDefault();const session=generation,button=field("admin-password-save");if(button.disabled)return;
    if(field("admin-new-password").value!==field("admin-confirm-password").value){feedback("admin-password-feedback","两次输入的新密码不一致。",true);return;}
    button.disabled=true;feedback("admin-password-feedback");
    try{await post("password",{currentPassword:field("admin-current-password").value,newPassword:field("admin-new-password").value,confirmPassword:field("admin-confirm-password").value});if(session===generation){field("admin-password-form").reset();clearSession();feedback("login-feedback","密码已修改，请使用新密码重新登录。");}}
    catch(error){if(session===generation)feedback("admin-password-feedback",errorText(error),true);}
    finally{button.disabled=false;}
  });
  field("permissions-cancel")?.addEventListener("click",()=>field("permissions-dialog").close());
  field("permissions-form")?.addEventListener("submit",async event=>{
    event.preventDefault();if(!permissionSupplier)return;const session=generation;field("permissions-save").disabled=true;
    try {await post("suppliers",{action:"permissions",id:permissionSupplier.id,orderTypes:[...field("permission-options").querySelectorAll("input:checked")].map(input=>input.value)});if(session===generation){field("permissions-dialog").close();await loadSuppliers();feedback("suppliers-feedback","授权已保存。");}}
    catch(error){if(session===generation)feedback("permissions-feedback",errorText(error),true);}finally{field("permissions-save").disabled=false;}
  });
  field("suppliers-reload")?.addEventListener("click", loadSuppliers);
  field("supplier-create-form")?.addEventListener("submit", async event => {
    event.preventDefault();
    if (field("supplier-create").disabled || !field("supplier-create-form").reportValidity()) return;
    const session = generation;
    field("supplier-create").disabled = true;
    try {
      await post("suppliers", {action:"create",name:field("supplier-name").value.trim(),username:field("supplier-username").value.trim(),password:field("supplier-password").value});
      if (session !== generation) return;
      field("supplier-create-form").reset(); feedback("suppliers-feedback", "供应商已创建，可从供应商入口登录。"); await loadSuppliers();
    } catch (error) { if (session === generation) feedback("suppliers-feedback",errorText(error),true); }
    finally { field("supplier-create").disabled = false; }
  });
  field("supplier-reset-cancel")?.addEventListener("click", () => field("supplier-reset-dialog").close());
  field("supplier-reset-dialog")?.addEventListener("close", () => { resetSupplier = null; field("supplier-reset-form").reset(); });
  field("supplier-reset-form")?.addEventListener("submit", async event => {
    event.preventDefault();
    if (!resetSupplier || field("supplier-reset-save").disabled || !field("supplier-reset-form").reportValidity()) return;
    const session = generation;
    field("supplier-reset-save").disabled = true;
    try {
      await post("suppliers", {action:"resetPassword",id:resetSupplier.id,password:field("supplier-new-password").value});
      if (session === generation) { field("supplier-reset-dialog").close(); feedback("suppliers-feedback", "密码已重置，供应商需重新登录。"); }
    } catch (error) { if (session === generation) feedback("supplier-reset-feedback",errorText(error),true); }
    finally { field("supplier-reset-save").disabled = false; }
  });
  field("assign-cancel")?.addEventListener("click", () => field("assign-dialog").close());
  field("assign-dialog")?.addEventListener("close", () => { assigningOrder = null; });
  field("assign-form")?.addEventListener("submit", async event => {
    event.preventDefault();
    if (!assigningOrder || field("assign-save").disabled) return;
    const session = generation; field("assign-save").disabled = true;
    try {
      await post("assign", {id:assigningOrder.id,supplierId:field("assign-supplier").value || null});
      if (session === generation) { field("assign-dialog").close(); await loadOrders([null],"订单指派已更新。"); }
    } catch(error) { if (session === generation) feedback("assign-feedback",errorText(error),true); }
    finally { field("assign-save").disabled = false; }
  });

  field("issue-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (field("issue").disabled) return;
    if (!field("issue-form").reportValidity()) return;
    const method = field("issue-method").value;
    if (!Object.hasOwn(methodNames, method)) {
      feedback("issue-feedback", "请选择本批卡密的充值通道。", true);
      field("issue-method").focus();
      return;
    }
    if (field("codes").value && !window.confirm("新卡密将替换上次结果。确认已保存上次生成的卡密？")) return;
    const current = generation;
    field("issue").disabled = true;
    feedback("issue-feedback", "正在生成卡密…");
    try {
      const data = await post("vouchers", { rechargeMethod: method, plan: field("plan").value, count: Number(field("count").value) });
      if (current !== generation) return;
      field("codes").value = data.codes.join("\n");
      field("codes-summary").textContent = methodNames[data.rechargeMethod] + " · " + data.plan + " · " + data.codes.length + " 张，通道与套餐已固定";
      field("codes-panel").hidden = false;
      feedback("issue-feedback", "卡密已生成，请复制保存本次结果。");
    } catch (error) {
      if (current === generation) feedback("issue-feedback", errorText(error), true);
    } finally {
      if (current === generation) field("issue").disabled = false;
    }
  });

  field("copy")?.addEventListener("click", async () => {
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
  field("credential-dialog").addEventListener("close", () => { if (!field("credential-dialog").open) clearCredential(); });
  field("credential-dialog").addEventListener("cancel", clearCredential);
  async function copyCredential(id, buttonId) {
    if (field(buttonId).disabled || !field(id).value) return;
    const request = credentialRequest;
    try {
      await navigator.clipboard.writeText(field(id).value);
      if (request === credentialRequest) feedback("credential-feedback", (id === "credential-value" ? "Session 已复制" : "凭据已复制") + "，请仅用于处理此订单。");
    } catch {
      if (request !== credentialRequest) return;
      field(id).select();
      feedback("credential-feedback", field(id).type === "password"
        ? "复制未完成，请先显示凭据后手动复制。"
        : "已选中凭据，请使用系统复制功能。");
    }
  }
  for (const [buttonId, id] of [
    ["credential-copy", "credential-value"], ["credential-email-copy", "credential-account-email"],
    ["credential-password-copy", "credential-password"], ["credential-two-factor-copy", "credential-two-factor"]
  ]) field(buttonId).addEventListener("click", () => copyCredential(id, buttonId));
  for (const [id, label] of [["credential-password", "密码"], ["credential-two-factor", "密钥"]]) {
    const button = field(id + "-reveal");
    button.addEventListener("click", () => {
      if (button.disabled || !field(id).value) return;
      const reveal = field(id).type === "password";
      field(id).type = reveal ? "text" : "password";
      button.textContent = (reveal ? "隐藏" : "显示") + label;
      button.setAttribute("aria-pressed", String(reveal));
    });
  }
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
  if (typeof document.querySelector !== "function") {
    window.addEventListener("pagehide", () => clearSession());
    return;
  }
  if(!supplierMode){
    const head=document.querySelector(".dashboard-head"),tools=document.createElement("div");tools.className="dashboard-tools";
    if(head){for(const id of ["sync-state","identity","logout"]){const element=field(id);if(element)tools.append(element);}head.append(tools);}
    for(const link of document.querySelectorAll(".business-nav a")){link.setAttribute("title",link.textContent.trim());link.addEventListener("click",()=>{if(window.matchMedia("(max-width: 760px)").matches){document.querySelector(".admin-shell")?.classList.remove("sidebar-collapsed");document.querySelector(".sidebar-toggle")?.setAttribute("aria-expanded","false");}});}
    document.addEventListener("keydown",event=>{if(event.key==="Escape"&&window.matchMedia("(max-width: 760px)").matches){document.querySelector(".admin-shell")?.classList.remove("sidebar-collapsed");document.querySelector(".sidebar-toggle")?.setAttribute("aria-expanded","false");}});
  }
  document.querySelector(".sidebar-toggle")?.addEventListener("click", (event) => {
    const shell = document.querySelector(".admin-shell");
    if (!shell) return;
    const collapsed = shell.classList.toggle("sidebar-collapsed");
    event.currentTarget.setAttribute("aria-expanded", String(window.matchMedia("(max-width: 760px)").matches ? collapsed : !collapsed));
  });
  if (!supplierMode) {
    let inventoryPage=1, inventoryRequest=0;
    async function inventory() {
      if (!bearer) return;
      const request=++inventoryRequest, session=generation;
      try {
        const data=await post("inventory",{page:inventoryPage,pageSize:Number(field("inventory-page-size").value),filter:field("inventory-filter").value,code:field("inventory-search").value.trim()});
        if(request!==inventoryRequest || session!==generation) return;
        field("inventory-summary").textContent=`累计 ${data.summary.total} 张 · 未兑换 ${data.summary.unused} 张 · 已兑换 ${data.summary.used} 张`;
        field("inventory-rows").replaceChildren();
        for(const record of data.records) {
          const row=document.createElement("tr");
          row.dataset.voucherMethod=record.rechargeMethod;row.dataset.voucherPlan=record.plan;row.dataset.voucherHasCode=String(Boolean(record.code));row.dataset.voucherState=record.voidedAt?"voided":record.orderId?"used":"unused";row.dataset.voucherDay=new Date(Date.parse(record.issuedAt)+28800000).toISOString().slice(0,10);row.dataset.voucherReference=record.reference;row.dataset.canVoid=String(!record.orderId&&!record.voidedAt);
          const codeCell=cell(row,record.code||"历史摘要："+record.reference);codeCell.setAttribute("data-no-i18n","");cell(row,methodNames[record.rechargeMethod]+" / "+record.plan);
          cell(row,dateFormat.format(new Date(record.issuedAt)));cell(row,record.voidedAt?"已作废":record.orderId ? (names[record.status]||"已兑换")+" / "+record.orderId : "未兑换");
          const action=cell(row,"");if(!record.orderId&&!record.voidedAt){const button=document.createElement("button");button.type="button";button.className="row-action";button.textContent="作废卡密";button.dataset.bulkAction="作废卡密";button.addEventListener("click",async()=>{if(!window.confirm("确认作废此卡密？作废后不可恢复。"))return;button.disabled=true;try{await post("inventory",{action:"void",reference:record.reference});if(session===generation)await inventory();}catch(error){if(session===generation)field("inventory-feedback").textContent=errorText(error);}finally{button.disabled=false;}});action.append(button);}
          field("inventory-rows").append(row);
        }
        field("inventory-feedback").textContent=data.records.length?"":"暂无卡密，请先生成并保存卡密。";
        field("inventory-page").textContent="第 "+data.page+" 页";
        field("inventory-prev").disabled=data.page<=1;field("inventory-next").disabled=!data.hasNext;
      } catch(error) {if(session===generation) field("inventory-feedback").textContent=errorText(error);}
    }
    let analyticsRequest=0;
    const beijingDay=()=>new Date(Date.now()+28800000).toISOString().slice(0,10);
    function analyticsRange(days){field("analytics-end").value=beijingDay();field("analytics-start").value=new Date(Date.parse(beijingDay())-(days-1)*86400000).toISOString().slice(0,10);}
    analyticsRange(7);
    function analysisTable(id,headers,rows){const table=document.createElement("table"),head=document.createElement("thead"),tr=document.createElement("tr"),body=document.createElement("tbody");for(const text of headers){const th=document.createElement("th");th.textContent=text;tr.append(th);}head.append(tr);for(const values of rows){const row=document.createElement("tr");for(const value of values)cell(row,String(value));body.append(row);}if(!rows.length){const row=document.createElement("tr");cell(row,"所选范围暂无数据");body.append(row);}table.append(head,body);field(id).replaceChildren(table);}
    async function loadAnalytics(){
      if(!bearer)return;const request=++analyticsRequest,session=generation;
      feedback("analytics-feedback","正在读取分析数据…");
      try{const data=await post("analytics",{start:field("analytics-start").value,end:field("analytics-end").value,currency:field("analytics-currency").value});if(request!==analyticsRequest||session!==generation)return;
        const o=data.orders,f=data.finance;
        field("today-profit").replaceChildren();for(const [label,value]of [["今日利润",money(data.todayProfit.profit,data.currency)],["今日销售额（按配置）",money(data.todayProfit.revenue,data.currency)],["今日总成本",money(data.todayProfit.cost,data.currency)],["今日完成订单",data.todayProfit.total],["待补定价订单",data.todayProfit.unpriced]]){const card=document.createElement("div"),span=document.createElement("span"),strong=document.createElement("strong");span.textContent=label;strong.textContent=value;card.append(span,strong);field("today-profit").append(card);}

        field("analytics-kpis").replaceChildren();
        for(const [label,value] of [["新增订单",o.total],["已完成",o.completed],["完成率",o.total?(o.completed/o.total*100).toFixed(1)+"%":"—"],["失败订单",o.failed],["待处理",o.pending],["处理中",o.processing],["平均交付时长",o.minutes===null?"—":Math.round(o.minutes)+" 分钟"],["供应商结算成本",money(f.earned,data.currency)]]){const card=document.createElement("div"),span=document.createElement("span"),strong=document.createElement("strong");span.textContent=label;strong.textContent=value;card.append(span,strong);field("analytics-kpis").append(card);}
        const byDay=new Map(data.trend.map(row=>[row.day,row]));const rows=[];for(let day=Date.parse(data.start);day<=Date.parse(data.end);day+=86400000){const date=new Date(day).toISOString().slice(0,10);rows.push(byDay.get(date)||{day:date,created:0,completed:0});}
        const max=Math.max(1,...rows.map(row=>row.created));field("analytics-trend").replaceChildren();
        for(const item of rows){const row=document.createElement("div"),label=document.createElement("span"),track=document.createElement("div"),bar=document.createElement("div"),count=document.createElement("span");row.className="trend-row";label.textContent=item.day;track.className="trend-track";bar.className="trend-bar";bar.style.width=(item.created/max*100)+"%";track.append(bar);count.textContent=item.created+" 新增 / "+item.completed+" 已完成";row.append(label,track,count);field("analytics-trend").append(row);}
        analysisTable("analytics-mix",["渠道 / 套餐","订单数","已完成","失败","完成率"],data.mix.map(r=>[methodNames[r.recharge_method]+" / "+r.plan,r.total,r.completed,r.failed,(r.completed/r.total*100).toFixed(1)+"%"]));
        analysisTable("analytics-inventory",["渠道 / 套餐","签发","未兑换","已兑换","兑换率"],data.inventory.map(r=>[methodNames[r.recharge_method]+" / "+r.plan,r.total,r.unused,r.used,(r.used/r.total*100).toFixed(1)+"%"]));
        field("inventory-summary").textContent="当前全量库存，已兑换指已绑定订单。";
        analysisTable("analytics-suppliers",["供应商","状态","完成量","当前处理中","结算成本"],data.suppliers.map(r=>[r.name,r.disabled?"已禁用":"启用",r.completed,r.active,money(r.earned,data.currency)]));
        analysisTable("analytics-finance",["指标","数值"],[["所选期间利润",money(data.periodProfit.profit,data.currency)],["期间销售额（按配置）",money(data.periodProfit.revenue,data.currency)],["期间总成本",money(data.periodProfit.cost,data.currency)],["利润待定价订单",data.periodProfit.unpriced],["完成订单",f.completed],["已计价成本",money(f.earned,data.currency)],["已付款",money(f.paid,data.currency)],["待付款",money(f.due,data.currency)],["待定价订单",f.unpriced]]);
        analysisTable("analytics-alerts",["待办","订单数"],[["待领取",data.alerts.queue],["超过 24 小时未完成",data.alerts.overdue],["凭据已过期的未完成订单",data.alerts.expired],["交付核验未通过",data.alerts.verification]]);
        feedback("analytics-feedback","更新于 "+dateFormat.format(new Date(data.updatedAt)));
      }catch(error){if(request===analyticsRequest&&session===generation)feedback("analytics-feedback",errorText(error),true);}
    }
    field("analytics-form").addEventListener("submit",event=>{event.preventDefault();loadAnalytics();});
    field("analytics-week").addEventListener("click",()=>{analyticsRange(7);loadAnalytics();});field("analytics-month").addEventListener("click",()=>{analyticsRange(30);loadAnalytics();});
    const routes={"#overview":["overview","数据分析"],"#orders-title":["orders","订单管理"],"#issue-title":["vouchers","卡密管理"],"#supplier-title":["suppliers","供应商管理"],"#settings":["settings","系统设置"],"#help":["help","帮助中心"]};
    function navigate() {
      const route=routes[location.hash]||routes["#overview"];
      for(const section of document.querySelectorAll("[data-view]")) section.hidden=section.dataset.view!==route[0];
      document.querySelector(".page-title h1").textContent=route[1];
      for(const link of document.querySelectorAll(".business-nav a")) {link.classList.toggle("active",routes[link.getAttribute("href")]?.[0]===route[0]);if(routes[link.getAttribute("href")]?.[0]===route[0]) link.setAttribute("aria-current","page");else link.removeAttribute("aria-current");}
      if(route[0]==="vouchers") inventory();
      if(route[0]==="overview") loadAnalytics();
      if(route[0]==="settings" && bearer)loadPricing();
    }
    window.addEventListener("hashchange",navigate);
    field("login-form").addEventListener("submit",()=>setTimeout(navigate,500));
    field("inventory-search-form").addEventListener("submit",event=>{event.preventDefault();inventoryPage=1;inventory();});
    field("inventory-clear").addEventListener("click",()=>{field("inventory-search").value="";field("inventory-filter").value="all";inventoryPage=1;inventory();});
    field("inventory-refresh").addEventListener("click",inventory);
    field("inventory-page-size").addEventListener("change",()=>{inventoryPage=1;inventory();});
    field("inventory-filter").addEventListener("change",()=>{inventoryPage=1;inventory();});
    field("inventory-prev").addEventListener("click",()=>{if(inventoryPage>1)inventoryPage--;inventory();});
    field("inventory-next").addEventListener("click",()=>{inventoryPage++;inventory();});
    field("issue-form").addEventListener("submit",()=>setTimeout(inventory,1000));
    try {const stored=localStorage.getItem("xuhang-refresh");if(["0","5","15","30"].includes(stored)) refreshMs=Number(stored)*1000;} catch {}
    field("refresh-seconds").value=String(refreshMs/1000);
    field("preferences-form").addEventListener("submit",event=>{
      event.preventDefault();refreshMs=Number(field("refresh-seconds").value)*1000;
      try {localStorage.setItem("xuhang-refresh",String(refreshMs/1000));field("preferences-feedback").textContent="设置已保存。";} catch {field("preferences-feedback").textContent="已应用本次设置，浏览器禁止持久保存。";}
      field("sync-state").textContent=refreshMs?"每 "+refreshMs/1000+" 秒同步订单":"已关闭自动同步，可手动刷新";scheduleRefresh();
    });
    window.XuhangBulk?.({post,refreshInventory:inventory,refreshSuppliers:loadSuppliers});
    navigate();
  }
  window.addEventListener("pagehide", () => clearSession());
})();
