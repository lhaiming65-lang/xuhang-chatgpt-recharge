const PLANS = new Set(["ChatGPT Plus", "ChatGPT Pro"]);
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const TRANSITIONS = {
  pending: ["processing", "completed", "failed"],
  processing: ["completed", "failed"],
  completed: [],
  failed: ["pending"],
};
const ORDER_FIELDS = "order_id, plan, account_email, status, created_at, updated_at";
const ROUTES = new Set([
  "/api/voucher/check", "/api/orders/create", "/api/orders/lookup",
  "/api/admin/vouchers", "/api/admin/orders", "/api/admin/update",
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
    if (received > 8192) {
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

function orderView(row, admin = false) {
  const email = row.account_email;
  return {
    id: row.order_id, plan: row.plan,
    email: admin ? email : email.charAt(0) + "***" + email.slice(email.indexOf("@")),
    status: row.status, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

async function issueVouchers(db, { plan, count }) {
  if (!PLANS.has(plan)) throw new ApiError(400, "请选择有效套餐。");
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new ApiError(400, "每次可生成 1 至 100 张卡密。");
  const codes = Array.from({ length: count }, generateCode);
  const hashes = await Promise.all(codes.map(hashCode));
  await db.prepare(
    "INSERT INTO vouchers(code_hash,plan,issued_at) SELECT value,?,? FROM json_each(?)"
  ).bind(plan, new Date().toISOString(), JSON.stringify(hashes)).run();
  return { codes, plan };
}

async function getVoucher(db, hash) {
  const voucher = await db.prepare("SELECT " + ORDER_FIELDS + " FROM vouchers WHERE code_hash=?")
    .bind(hash).first();
  if (!voucher) throw new ApiError(404, "未找到此卡密，请核对后重试。");
  return voucher;
}

async function createOrder(db, data, hash) {
  const email = emailAddress(data.email);
  const id = "GPT-" + crypto.randomUUID().replaceAll("-", "").toUpperCase();
  const now = new Date().toISOString();
  // The conditional update reserves the voucher and records the order in a single write.
  const row = await db.prepare(
    "UPDATE vouchers SET order_id=?,account_email=?,status='pending',created_at=?,updated_at=? " +
    "WHERE code_hash=? AND order_id IS NULL RETURNING " + ORDER_FIELDS
  ).bind(id, email, now, now, hash).first();
  if (row) return { order: orderView(row) };
  const existing = await getVoucher(db, hash);
  if (existing.account_email !== email) throw new ApiError(409, "此卡密已提交订单，请使用订单查询查看进度。");
  return { order: orderView(existing) };
}

function isStatus(value) {
  return typeof value === "string" && Object.hasOwn(TRANSITIONS, value);
}

async function listOrders(db, { status, limit = 100, cursor }) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ApiError(400, "每页订单数应在 1 至 100 之间。");
  const where = ["order_id IS NOT NULL"];
  const args = [];
  if (status !== undefined) {
    if (!isStatus(status)) throw new ApiError(400, "订单状态无效。");
    where.push("status=?");
    args.push(status);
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
    "UPDATE vouchers SET status=?,updated_at=? WHERE order_id=? AND status=? RETURNING " + ORDER_FIELDS
  ).bind(status, new Date().toISOString(), id, current.status).first();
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
    if (path === "/api/admin/vouchers") return response(await issueVouchers(env.DB, data), 201);
    if (path === "/api/admin/orders") return response(await listOrders(env.DB, data));
    if (path === "/api/admin/update") return response(await updateOrder(env.DB, data));
    const hash = await hashCode(data.code);
    if (path === "/api/orders/create") return response(await createOrder(env.DB, data, hash));
    const voucher = await getVoucher(env.DB, hash);
    const order = voucher.order_id ? orderView(voucher) : null;
    if (path === "/api/voucher/check") return response({ plan: voucher.plan, order });
    if (!order) throw new ApiError(404, "这张卡密还没有订单。");
    return response({ order });
  } catch (err) {
    if (err instanceof ApiError) return response({ error: err.message }, err.status);
    return response({ error: "服务暂时不可用，请稍后重试。" }, 503);
  }
}
