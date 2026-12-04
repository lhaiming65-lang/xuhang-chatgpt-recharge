const PLANS = new Set(["ChatGPT Plus", "ChatGPT Pro"]);
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const TRANSITIONS = {
  pending: ["processing", "completed", "failed"],
  processing: ["completed", "failed"],
  completed: [],
  failed: ["pending"],
};
const ORDER_FIELDS = "order_id, plan, account_email, recharge_method, status, created_at, updated_at, " +
  "(session_ciphertext IS NOT NULL) AS has_session, session_expires_at";
const ROUTES = new Set([
  "/api/voucher/check", "/api/orders/preview", "/api/orders/create", "/api/orders/lookup",
  "/api/admin/vouchers", "/api/admin/orders", "/api/admin/update", "/api/admin/credential",
]);

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function response(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

async function readData(request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new ApiError(415, "请使用 JSON 提交。");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError(400, "请填写提交信息。");
  const decoder = new TextDecoder();
  let received = 0;
  let raw = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > 65536) {
      await reader.cancel();
      throw new ApiError(413, "提交内容过长。");
    }
    raw += decoder.decode(value, { stream: true });
  }
  try {
    const obj = JSON.parse(raw + decoder.decode());
    if (obj && typeof obj === "object" && !Array.isArray(obj)) return obj;
  } catch {
    // Malformed JSON uses the same error as a non-object JSON payload.
  }
  throw new ApiError(400, "提交信息格式有误。");
}

async function sha256(value) {
  const bytes = new TextEncoder().encode(value);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

async function requireAdmin(request, env) {
  if (typeof env.ADMIN_TOKEN !== "string" || env.ADMIN_TOKEN.length < 24) {
    throw new ApiError(503, "后台管理密钥尚未配置。");
  }
  const provided = /^Bearer ([^\s]+)$/i.exec(request.headers.get("authorization") || "")?.[1] || "";
  const [expected, actual] = await Promise.all([sha256(env.ADMIN_TOKEN), sha256(provided)]);
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected[i] ^ actual[i];
  if (diff !== 0) throw new ApiError(401, "管理密钥无效。");
}

function generateCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(25));
  const chars = Array.from(bytes, n => ALPHABET[n & 31]).join("");
  return "GPT-" + chars.match(/.{5}/g).join("-");
}

async function hashCode(code) {
  if (typeof code !== "string") throw new ApiError(400, "请输入卡密。");
  const normalized = code.toUpperCase().replace(/[\s-]/g, "");
  if (!/^GPT[A-HJ-NP-Z2-9]{25}$/.test(normalized)) throw new ApiError(400, "卡密格式有误，请核对后重试。");
  const digest = await sha256(normalized);
  return Array.from(digest, n => n.toString(16).padStart(2, "0")).join("");
}

function emailAddress(input) {
  const email = typeof input === "string" ? input.trim() : "";
  const [local, domain] = email.split("@");
  if (email.length > 254 || !local || local.length > 64 ||
      !/^[^\s@<>]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email) ||
      domain.split(".").some(label => label.length > 63 || label.startsWith("-") || label.endsWith("-"))) {
    throw new ApiError(400, "请输入有效的 ChatGPT 账号邮箱。");
  }
  return local + "@" + domain.toLowerCase();
}

function jwtClaims(token) {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    if (parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) throw new Error();
    const bytes = Uint8Array.from(atob(parts[1].replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
    const claims = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!claims || typeof claims !== "object" || Array.isArray(claims)) throw new Error();
    return claims;
  } catch {
    throw new ApiError(400, "Token 格式有误，请重新复制完整登录信息。");
  }
}

function readSession(data) {
  if (data.consent !== true) throw new ApiError(400, "请确认授权商家使用本次登录凭据处理充值订单。");
  if (typeof data.sessionInfo !== "string" || !data.sessionInfo.trim()) {
    throw new ApiError(400, "请粘贴完整登录信息或 Token。");
  }
  const input = data.sessionInfo.trim();
  let session = {};
  let token = input;
  if (input.startsWith("{")) {
    try { session = JSON.parse(input); } catch {
      throw new ApiError(400, "登录信息 JSON 不完整，请重新复制全部内容。");
    }
    token = session.accessToken;
  }
  if (typeof token !== "string" || token.length < 32 || token.length > 32768 || /[^\x21-\x7e]/.test(token)) {
    throw new ApiError(400, "登录信息缺少有效格式的 accessToken，请重新复制。");
  }
  const claims = jwtClaims(token);
  const providedEmails = [session.user?.email, claims?.email, claims?.["https://api.openai.com/profile"]?.email]
    .filter(value => value !== undefined && value !== null);
  if (!providedEmails.length) throw new ApiError(400, "无法识别账号邮箱，请粘贴包含 user.email 和 accessToken 的完整登录信息。");
  const emails = providedEmails.map(emailAddress);
  if (emails.some(email => email.toLowerCase() !== emails[0].toLowerCase())) {
    throw new ApiError(400, "登录信息中的账号邮箱不一致，请重新获取同一账号的完整信息。");
  }
  const deadlines = [Date.now() + 24 * 60 * 60 * 1000];
  if (session.expires !== undefined) {
    const expiry = typeof session.expires === "string" ? Date.parse(session.expires) : NaN;
    if (!Number.isFinite(expiry)) throw new ApiError(400, "登录信息中的到期时间格式有误。");
    deadlines.push(expiry);
  }
  if (claims?.exp !== undefined) {
    if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) throw new ApiError(400, "Token 到期时间格式有误。");
    deadlines.push(claims.exp * 1000);
  }
  const expires = Math.min(...deadlines);
  if (expires <= Date.now()) throw new ApiError(400, "登录信息已过期，请重新登录后获取。");
  // Reading claims identifies the submitted account; it does not verify the token with its issuer.
  return { token, email: emails[0], expiresAt: new Date(expires).toISOString() };
}

function rechargeMethod(value) {
  if (value !== "session" && value !== "account") throw new ApiError(400, "请选择有效的充值通道。");
  return value;
}

function readCredentialInput(data) {
  const method = rechargeMethod(data.rechargeMethod);
  if (method === "session") {
    const session = readSession(data);
    return { method, email: session.email, plaintext: session.token, expiresAt: session.expiresAt };
  }
  if (data.consent !== true) throw new ApiError(400, "请确认授权商家使用账号、密码和 2FA 密钥处理本次充值订单。");
  const account = data.account;
  if (!account || typeof account !== "object" || Array.isArray(account)) throw new ApiError(400, "请填写账号、密码和 2FA 密钥。");
  const email = emailAddress(account.email);
  const password = account.password;
  if (typeof password !== "string" || !password.length || password.length > 1024) {
    throw new ApiError(400, "请填写账号密码，长度应为 1 至 1024 个字符。");
  }
  const normalized = typeof account.twoFactorSecret === "string"
    ? account.twoFactorSecret.replace(/[\s-]/g, "").toUpperCase() : "";
  const secret = /^([A-Z2-7]{16,128})(={0,6})$/.exec(normalized);
  const expectedPadding = { 0:0, 2:6, 4:4, 5:3, 7:1 }[secret?.[1].length % 8];
  if (!secret || expectedPadding === undefined || (secret[2] && secret[2].length !== expectedPadding)) {
    throw new ApiError(400, "请填写 16 至 128 位 Base32 格式的 2FA 长期密钥，6 位动态验证码无法用于此通道。");
  }
  const twoFactorSecret = secret[1];
  return {
    method, email, plaintext: JSON.stringify({ email, password, twoFactorSecret }),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
}

async function encryptionKey(env) {
  if (typeof env.SESSION_ENCRYPTION_KEY !== "string" || !/^[a-f0-9]{64}$/i.test(env.SESSION_ENCRYPTION_KEY)) {
    throw new ApiError(503, "登录凭据加密服务尚未配置，请稍后重试。");
  }
  const bytes = Uint8Array.from(env.SESSION_ENCRYPTION_KEY.match(/../g), hex => parseInt(hex, 16));
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function base64(bytes) {
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(""));
}

async function encryptCredential(env, orderId, plaintext) {
  const key = await encryptionKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({
    name: "AES-GCM", iv, additionalData: new TextEncoder().encode(orderId)
  }, key, new TextEncoder().encode(plaintext));
  return "v1." + base64(iv) + "." + base64(new Uint8Array(ciphertext));
}

async function decryptCredential(env, orderId, stored) {
  const key = await encryptionKey(env);
  const [version, iv, encrypted] = stored.split(".");
  if (version !== "v1" || !iv || !encrypted) throw new ApiError(503, "登录凭据暂时无法读取。");
  const bytes = await crypto.subtle.decrypt({
    name: "AES-GCM", iv: Uint8Array.from(atob(iv), c => c.charCodeAt(0)),
    additionalData: new TextEncoder().encode(orderId)
  }, key, Uint8Array.from(atob(encrypted), c => c.charCodeAt(0)));
  return new TextDecoder().decode(bytes);
}

function orderView(row, admin = false) {
  const email = row.account_email;
  return {
    id: row.order_id, plan: row.plan, rechargeMethod: row.recharge_method,
    email: admin ? email : email.charAt(0) + "***" + email.slice(email.indexOf("@")),
    status: row.status, createdAt: row.created_at, updatedAt: row.updated_at,
    ...(admin ? {
      hasCredential: Boolean(row.has_session) && ["pending", "processing"].includes(row.status) && row.session_expires_at > new Date().toISOString(),
      credentialExpiresAt: row.session_expires_at,
    } : {}),
  };
}

async function issueVouchers(db, { plan, count, rechargeMethod: selectedMethod }) {
  const method = rechargeMethod(selectedMethod);
  if (!PLANS.has(plan)) throw new ApiError(400, "请选择有效套餐。");
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new ApiError(400, "每次可生成 1 至 100 张卡密。");
  const codes = Array.from({ length: count }, generateCode);
  const hashes = await Promise.all(codes.map(hashCode));
  await db.prepare(
    "INSERT INTO vouchers(code_hash,plan,issued_at,recharge_method) SELECT value,?,?,? FROM json_each(?)"
  ).bind(plan, new Date().toISOString(), method, JSON.stringify(hashes)).run();
  return { codes, plan, rechargeMethod: method };
}

async function getVoucher(db, hash) {
  const voucher = await db.prepare("SELECT " + ORDER_FIELDS + " FROM vouchers WHERE code_hash=?")
    .bind(hash).first();
  if (!voucher) throw new ApiError(404, "未找到此卡密，请核对后重试。");
  return voucher;
}

function requireVoucherMethod(voucher, selectedMethod) {
  const method = rechargeMethod(selectedMethod);
  if (voucher.recharge_method !== method) {
    const label = voucher.recharge_method === "session" ? "Session 充值" : "上号充值";
    throw new ApiError(409, "该卡密仅适用于" + label + "通道，请切换后重试。");
  }
}

async function createOrder(env, data, hash) {
  const db = env.DB;
  const voucher = await getVoucher(db, hash);
  requireVoucherMethod(voucher, data.rechargeMethod);
  if (voucher.order_id) return { order: orderView(voucher) };
  const credential = readCredentialInput(data);
  const id = "GPT-" + crypto.randomUUID().replaceAll("-", "").toUpperCase();
  const now = new Date().toISOString();
  const encrypted = await encryptCredential(env, id, credential.plaintext);
  // The conditional update reserves the voucher and records the order in a single write.
  const row = await db.prepare(
    "UPDATE vouchers SET order_id=?,account_email=?,status='pending',created_at=?,updated_at=?,session_ciphertext=?,session_expires_at=? " +
    "WHERE code_hash=? AND recharge_method=? AND order_id IS NULL RETURNING " + ORDER_FIELDS
  ).bind(id, credential.email, now, now, encrypted, credential.expiresAt, hash, credential.method).first();
  if (row) return { order: orderView(row) };
  const existing = await getVoucher(db, hash);
  requireVoucherMethod(existing, data.rechargeMethod);
  return { order: orderView(existing) };
}

async function previewOrder(db, data, hash) {
  const voucher = await getVoucher(db, hash);
  requireVoucherMethod(voucher, data.rechargeMethod);
  if (voucher.order_id) {
    const order = orderView(voucher);
    return { plan: voucher.plan, email: order.email, rechargeMethod: order.rechargeMethod, order };
  }
  const credential = readCredentialInput(data);
  return { plan: voucher.plan, email: credential.email, rechargeMethod: credential.method, order: null };
}

async function getCredential(env, { id }) {
  if (typeof id !== "string" || !/^GPT-[0-9A-F]{32}$/.test(id)) throw new ApiError(400, "订单编号无效。");
  const row = await env.DB.prepare(
    "SELECT status,recharge_method,session_ciphertext,session_expires_at FROM vouchers WHERE order_id=?"
  ).bind(id).first();
  if (!row) throw new ApiError(404, "未找到此订单。");
  if (!["pending", "processing"].includes(row.status) || !row.session_ciphertext || row.session_expires_at <= new Date().toISOString()) {
    throw new ApiError(409, "此订单没有可读取的有效期内登录凭据。");
  }
  const plaintext = await decryptCredential(env, id, row.session_ciphertext);
  // Recheck after decryption so a concurrent completion cannot release a cleared credential.
  const stillActive = await env.DB.prepare(
    "SELECT order_id FROM vouchers WHERE order_id=? AND status IN ('pending','processing') " +
    "AND session_ciphertext=? AND session_expires_at>?"
  ).bind(id, row.session_ciphertext, new Date().toISOString()).first();
  if (!stillActive) throw new ApiError(409, "订单或登录凭据已有变更，请刷新列表。");
  if (row.recharge_method === "account") {
    const account = JSON.parse(plaintext);
    return {
      rechargeMethod: "account", email: account.email, password: account.password,
      twoFactorSecret: account.twoFactorSecret, expiresAt: row.session_expires_at,
    };
  }
  return { rechargeMethod: "session", accessToken: plaintext, expiresAt: row.session_expires_at };
}

function isStatus(value) {
  return typeof value === "string" && Object.hasOwn(TRANSITIONS, value);
}

async function listOrders(db, { status, rechargeMethod: method, limit = 100, cursor }) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ApiError(400, "每页订单数应在 1 至 100 之间。");
  const where = ["order_id IS NOT NULL"];
  const args = [];
  if (status !== undefined) {
    if (!isStatus(status)) throw new ApiError(400, "订单状态无效。");
    where.push("status=?");
    args.push(status);
  }
  if (method !== undefined) {
    where.push("recharge_method=?");
    args.push(rechargeMethod(method));
  }
  if (cursor !== undefined) {
    const match = typeof cursor === "string" && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\/(GPT-[0-9A-F]{32})$/.exec(cursor);
    if (!match) throw new ApiError(400, "分页位置无效，请刷新列表。");
    where.push("(created_at,order_id)<(?,?)");
    args.push(match[1], match[2]);
  }
  const result = await db.prepare(
    "SELECT " + ORDER_FIELDS + " FROM vouchers WHERE " + where.join(" AND ") +
    " ORDER BY created_at DESC,order_id DESC LIMIT ?"
  ).bind(...args, limit + 1).all();
  const orders = result.results.slice(0, limit).map(row => orderView(row, true));
  const last = orders.at(-1);
  return { orders, nextCursor: result.results.length > limit ? last.createdAt + "/" + last.id : null };
}

async function updateOrder(db, { id, status }) {
  if (typeof id !== "string" || !/^GPT-[0-9A-F]{32}$/.test(id)) throw new ApiError(400, "订单编号无效。");
  if (!isStatus(status)) throw new ApiError(400, "请选择有效的订单状态。");
  const current = await db.prepare("SELECT " + ORDER_FIELDS + " FROM vouchers WHERE order_id=?").bind(id).first();
  if (!current) throw new ApiError(404, "未找到此订单。");
  if (current.status === status) return { order: orderView(current, true) };
  if (!TRANSITIONS[current.status].includes(status)) throw new ApiError(409, "此订单当前状态无法执行此操作，请刷新列表。");
  const updated = await db.prepare(
    "UPDATE vouchers SET status=?,updated_at=?, " +
    "session_ciphertext=CASE WHEN ?='completed' THEN NULL ELSE session_ciphertext END, " +
    "session_expires_at=CASE WHEN ?='completed' THEN NULL ELSE session_expires_at END " +
    "WHERE order_id=? AND status=? RETURNING " + ORDER_FIELDS
  ).bind(status, new Date().toISOString(), status, status, id, current.status).first();
  if (!updated) throw new ApiError(409, "订单状态已有变更，请刷新列表。");
  return { order: orderView(updated, true) };
}

export async function handleApi(request, env) {
  try {
    const path = new URL(request.url).pathname;
    if (!ROUTES.has(path)) throw new ApiError(404, "接口不存在。");
    if (request.method !== "POST") throw new ApiError(405, "请使用 POST 提交。");
    if (path.startsWith("/api/admin/")) await requireAdmin(request, env);
    if (!env.DB) throw new ApiError(503, "数据库暂未连接，请稍后重试。");
    const data = await readData(request);
    await env.DB.prepare(
      "UPDATE vouchers SET session_ciphertext=NULL,session_expires_at=NULL WHERE session_expires_at<=?"
    ).bind(new Date().toISOString()).run();
    if (path === "/api/admin/vouchers") return response(await issueVouchers(env.DB, data), 201);
    if (path === "/api/admin/orders") return response(await listOrders(env.DB, data));
    if (path === "/api/admin/update") return response(await updateOrder(env.DB, data));
    if (path === "/api/admin/credential") return response(await getCredential(env, data));
    const hash = await hashCode(data.code);
    if (path === "/api/orders/create") return response(await createOrder(env, data, hash));
    if (path === "/api/orders/preview") return response(await previewOrder(env.DB, data, hash));
    const voucher = await getVoucher(env.DB, hash);
    if (path === "/api/voucher/check") {
      requireVoucherMethod(voucher, data.rechargeMethod);
      return response({ plan: voucher.plan, rechargeMethod: voucher.recharge_method, order: voucher.order_id ? orderView(voucher) : null });
    }
    const order = voucher.order_id ? orderView(voucher) : null;
    if (!order) throw new ApiError(404, "这张卡密还没有订单。");
    return response({ order });
  } catch (err) {
    if (err instanceof ApiError) return response({ error: err.message }, err.status);
    return response({ error: "服务暂时不可用，请稍后重试。" }, 503);
  }
}
