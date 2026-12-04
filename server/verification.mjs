// Adapter inferred from the public query page, not an official OpenAI API.
// Only these fixed HTTPS endpoints receive customer credentials.
const SUBSCRIPTION_API = "https://gptserve.freespaces.app/api/subscription/";

function subscriptionDate(value) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" && typeof value !== "number") return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) && time > Date.UTC(2000, 0, 1) ? new Date(time).toISOString() : null;
}

async function subscriptionRequest(endpoint, body, signal, fetcher) {
  const response = await fetcher(SUBSCRIPTION_API + endpoint, {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body), cache: "no-store", redirect: "error", signal,
  });
  if (!response.ok || !response.body) throw new Error("订阅查询服务暂时不可用。");
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 256 * 1024) throw new Error("订阅查询响应异常。");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let result;
  try { result = JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new Error("订阅查询响应无法识别。"); }
  if (result?.code !== 200 || !result.data || typeof result.data !== "object") {
    throw new Error("订阅查询未返回有效结果，请更新凭据或稍后重试。");
  }
  return result.data;
}

export async function verifySubscription({ accessToken, email, plan, phase = "completion", baseline }, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 14000);
  const fetcher = options.fetcher || fetch;
  const now = options.now ?? Date.now();
  try {
    const session = await subscriptionRequest("build_json_by_access_token", { accessToken }, controller.signal, fetcher);
    if (typeof session.accessToken !== "string" || !session.accessToken) throw new Error("登录信息转换失败。");
    if (String(session.user?.email || "").toLowerCase() !== email.toLowerCase()) throw new Error("查询返回的账号与订单不一致。");
    const data = await subscriptionRequest("info", { token: session }, controller.signal, fetcher);
    if (String(data.token?.user?.email || "").toLowerCase() !== email.toLowerCase()) throw new Error("查询返回的账号与订单不一致。");
    if (!Object.hasOwn(data, "account_type") || !["string", "object"].includes(typeof data.account_type)) throw new Error("无法识别订阅类型。");
    const type = String(data.account_type ?? "").trim().toLowerCase();
    const currentPlan = ["plus", "pro"].includes(type) ? type : ["", "free"].includes(type) ? "free" : "other";
    const expiresAt = subscriptionDate(data.expire_time);
    const startTime = subscriptionDate(data.start_time);
    // Unknown types, invalid expiry, or ambiguous overdue flags never certify payment.
    const active = ["plus", "pro"].includes(currentPlan) && data.is_overdue === false && !!expiresAt && Date.parse(expiresAt) > now;
    const snapshot = { active, plan: currentPlan, startTime, expiresAt };
    const currentLabel = currentPlan === "plus" ? "ChatGPT Plus" : currentPlan === "pro" ? "ChatGPT Pro" : "Free";
    if (phase === "baseline") {
      if (currentPlan === "other" || (currentPlan !== "free" && (!expiresAt || typeof data.is_overdue !== "boolean"))) throw new Error("充值前订阅状态无法确认，请稍后重试。");
      return { active, plan: currentLabel, snapshot };
    }
    if (!baseline || typeof baseline.active !== "boolean" || !["free", "plus", "pro"].includes(baseline.plan)) return { active: false, plan: currentLabel, reason: "缺少充值前核对记录。", snapshot };
    if (!active || currentLabel !== plan) return { active: false, plan: currentLabel, reason: "尚未查询到订单对应的有效订阅。", snapshot };
    const previousExpiry = subscriptionDate(baseline.expiresAt);
    const extended = previousExpiry && Date.parse(expiresAt) - Date.parse(previousExpiry) >= 60000;
    const upgraded = baseline.plan === "plus" && currentPlan === "pro";
    const changed = !baseline.active || extended || upgraded;
    return { active: !!changed, plan: currentLabel, snapshot, reason: changed ? "已核实订阅开通或有效期延长。" : "订阅状态与充值前一致，尚未核实本次充值。" };
  } catch (error) {
    if (error.name === "AbortError") throw new Error("订阅查询超时，请稍后重试。");
    // Do not propagate upstream responses, which can contain credentials.
    throw new Error("订阅查询未完成，请稍后重试；系统不会将订单标记为完成。");
  } finally {
    clearTimeout(timeout);
  }
}
