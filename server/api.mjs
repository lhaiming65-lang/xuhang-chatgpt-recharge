import { analytics } from "./analytics.mjs";
const PLANS = new Set(["ChatGPT Plus", "ChatGPT Pro"]);
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const BASELINE_UNAVAILABLE_MESSAGE = "充值前状态暂未核实，不影响查看 Session；自动确认完成仍需核验。";
const TRANSITIONS = {
  pending: ["processing", "completed", "failed"],
  processing: ["completed", "failed"],
  completed: [],
  failed: ["pending"],
};
const ORDER_FIELDS = "customer_confirmed_at,order_id, plan, account_email, recharge_method, status, created_at, updated_at, " +
  "(session_ciphertext IS NOT NULL) AS has_session, session_expires_at, supplier_id, delivery_status, " +
  "(evidence_key IS NOT NULL) AS has_evidence, verification_message, verification_expires_at, " +
  "(verify_baseline IS NOT NULL) AS baseline_ready, baseline_message, baseline_expires_at";
const ROUTES = new Set([
  "/api/orders/confirm", "/api/voucher/check", "/api/orders/preview", "/api/orders/create", "/api/orders/lookup",
  "/api/admin/vouchers", "/api/admin/orders", "/api/admin/update", "/api/admin/credential",
  "/api/admin/me", "/api/admin/suppliers", "/api/admin/claim", "/api/admin/assign", "/api/admin/evidence",
  "/api/supplier/login", "/api/admin/logout",
  "/api/admin/pricing", "/api/admin/password", "/api/admin/analytics", "/api/admin/settlements", "/api/admin/baseline", "/api/admin/login", "/api/admin/inventory",
]);
const ACTIVE_ACTOR_SQL = "((?='root' AND EXISTS (SELECT 1 FROM admin_sessions ads JOIN administrators a ON a.id=ads.admin_id " +
  "WHERE ads.token_hash=? AND ads.expires_at>? AND ads.password_version=a.password_salt)) " +
  "OR (?='supplier' AND EXISTS (SELECT 1 FROM supplier_sessions ss JOIN suppliers s ON s.id=ss.supplier_id " +
  "WHERE ss.token_hash=? AND ss.supplier_id=? AND ss.expires_at>? AND s.disabled=0 AND ss.password_version=s.password_salt)))";

function actorSqlArgs(actor) {
  const now = new Date().toISOString();
  return [actor.role,actor.tokenHash,now,actor.role,actor.tokenHash,actor.supplierId,now];
}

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
  const provided = /^Bearer ([^\s]+)$/i.exec(request.headers.get("authorization") || "")?.[1] || "";
  const tokenHash = Array.from(await sha256(provided), n => n.toString(16).padStart(2,"0")).join("");
  const adminSession = await env.DB.prepare(
    "SELECT administrators.id FROM admin_sessions JOIN administrators ON administrators.id=admin_sessions.admin_id " +
    "WHERE token_hash=? AND expires_at>? AND password_version=administrators.password_salt"
  ).bind(tokenHash,new Date().toISOString()).first();
  if (adminSession) return { role:"root",supplierId:null,name:"超级管理员",tokenHash };
  const session = await env.DB.prepare(
    "SELECT suppliers.id,suppliers.name FROM supplier_sessions JOIN suppliers ON suppliers.id=supplier_sessions.supplier_id " +
    "WHERE token_hash=? AND expires_at>? AND disabled=0 AND password_version=suppliers.password_salt"
  ).bind(tokenHash,new Date().toISOString()).first();
  if (!session) throw new ApiError(401, "登录凭据无效或已过期，请重新登录。");
  return { role:"supplier",supplierId:session.id,name:session.name,tokenHash };
}

function requireRoot(actor) {
  if (actor.role !== "root") throw new ApiError(403,"此操作需要超级管理员权限。");
}

async function actorActive(env, actor) {
  const session = await env.DB.prepare("SELECT 1 AS active WHERE " + ACTIVE_ACTOR_SQL).bind(...actorSqlArgs(actor)).first();
  return Boolean(session);
}

async function requireActiveActor(env, actor) {
  if (!await actorActive(env, actor)) throw new ApiError(401, "登录凭据已失效，请重新登录。");
}

async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",iterations:100000,salt:new TextEncoder().encode(salt)},key,256);
  return base64(new Uint8Array(bits));
}

function supplierPassword(password) {
  if (typeof password !== "string" || password.length < 10 || password.length > 128) throw new ApiError(400,"供应商密码需要 10 至 128 个字符。");
  return password;
}

export async function initializeAdmin(env, {username, password} = {}) {
  if (!env.DB) throw new ApiError(503, "数据库暂未连接。");
  const existing = await env.DB.prepare("SELECT username FROM administrators WHERE id='root'").first();
  if (existing) return {created:false,username:existing.username};
  const normalized = typeof username === "string" ? username.trim().toLowerCase() : "";
  if (!/^[a-z0-9_.-]{3,64}$/.test(normalized) || typeof password !== "string" || password.length < 10 || password.length > 128) {
    throw new ApiError(503, "管理员账号尚未配置，请设置管理员用户名和 10 至 128 位密码。");
  }
  const salt = base64(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await passwordHash(password,salt);
  const created = await env.DB.prepare(
    "INSERT INTO administrators(id,username,password_hash,password_salt,created_at) VALUES ('root',?,?,?,?) " +
    "ON CONFLICT(id) DO NOTHING RETURNING username"
  ).bind(normalized,hash,salt,new Date().toISOString()).first();
  const persisted = created || await env.DB.prepare("SELECT username FROM administrators WHERE id='root'").first();
  return {created:Boolean(created),username:persisted.username};
}

async function limitLoginAttempts(env, request, username, namespace) {
  const now = new Date().toISOString();
  const reset = new Date(Date.now()+15*60*1000).toISOString();
  const keys = [namespace+"user:"+username,namespace+"ip:"+(request.headers.get("cf-connecting-ip")||"local")];
  for (const [index,key] of keys.entries()) {
    const attempt = await env.DB.prepare(
      "INSERT INTO supplier_login_attempts(key,attempts,reset_at) VALUES (?,1,?) " +
      "ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN reset_at<=? THEN 1 ELSE attempts+1 END, " +
      "reset_at=CASE WHEN reset_at<=? THEN excluded.reset_at ELSE reset_at END RETURNING attempts"
    ).bind(key,reset,now,now).first();
    if (attempt.attempts > (index===0?10:60)) throw new ApiError(429,"登录尝试过多，请 15 分钟后重试。");
  }
}

async function adminLogin(env, data, request) {
  await initializeAdmin(env,{username:env.ADMIN_USERNAME,password:env.ADMIN_PASSWORD});
  const username = typeof data.username === "string" ? data.username.trim().toLowerCase() : "";
  const password = typeof data.password === "string" ? data.password : "";
  if (!/^[a-z0-9_.-]{3,64}$/.test(username) || !password || password.length > 128) throw new ApiError(401,"用户名或密码不正确。");
  await limitLoginAttempts(env,request,username,"admin:");
  const admin = await env.DB.prepare("SELECT * FROM administrators WHERE id='root'").first();
  const actual = await passwordHash(password,admin.password_salt);
  if (username!==admin.username || actual!==admin.password_hash) throw new ApiError(401,"用户名或密码不正确。");
  const token = "admin_"+base64(crypto.getRandomValues(new Uint8Array(32))).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
  const hash = Array.from(await sha256(token),n=>n.toString(16).padStart(2,"0")).join("");
  const expiresAt = new Date(Date.now()+8*60*60*1000).toISOString();
  await env.DB.prepare("INSERT INTO admin_sessions(token_hash,admin_id,password_version,expires_at) VALUES (?,'root',?,?)")
    .bind(hash,admin.password_salt,expiresAt).run();
  return {token,expiresAt,role:"root",name:"超级管理员"};
}

async function supplierLogin(env, data, request) {
  const username = typeof data.username === "string" ? data.username.trim().toLowerCase() : "";
  const password = typeof data.password === "string" ? data.password : "";
  if (!/^[a-z0-9_.-]{3,64}$/.test(username) || !password || password.length > 128) throw new ApiError(401,"用户名或密码不正确。");
  await limitLoginAttempts(env,request,username,"supplier:");
  const supplier = await env.DB.prepare("SELECT * FROM suppliers WHERE username=?").bind(username).first();
  const actual = await passwordHash(password,supplier?.password_salt||"unregistered-supplier-salt");
  if (!supplier || supplier.disabled || actual !== supplier.password_hash) throw new ApiError(401,"用户名或密码不正确。");
  const token = "supplier_"+base64(crypto.getRandomValues(new Uint8Array(32))).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
  const hash = Array.from(await sha256(token),n=>n.toString(16).padStart(2,"0")).join("");
  const expiresAt = new Date(Date.now()+8*60*60*1000).toISOString();
  await env.DB.prepare("INSERT INTO supplier_sessions(token_hash,supplier_id,password_version,expires_at) VALUES (?,?,?,?)").bind(hash,supplier.id,supplier.password_salt,expiresAt).run();
  return {token,expiresAt,role:"supplier",supplier:{id:supplier.id,name:supplier.name}};
}

async function manageSuppliers(env, data, actor) {
  requireRoot(actor);
  if (data.action === "create") {
    const username = typeof data.username === "string" ? data.username.trim().toLowerCase() : "";
    const name = typeof data.name === "string" ? data.name.trim() : "";
    if (!/^[a-z0-9_.-]{3,64}$/.test(username) || !name || name.length>100) throw new ApiError(400,"请填写有效用户名和供应商名称。");
    const salt=base64(crypto.getRandomValues(new Uint8Array(16)));
    const hash=await passwordHash(supplierPassword(data.password),salt);
    const created=await env.DB.prepare("INSERT INTO suppliers(id,username,name,password_hash,password_salt,created_at) VALUES (?,?,?,?,?,?) ON CONFLICT(username) DO NOTHING RETURNING id")
      .bind("SUP-"+crypto.randomUUID(),username,name,hash,salt,new Date().toISOString()).first();
    if (!created) throw new ApiError(409,"供应商用户名已存在。");
  } else if(data.action==="permissions") {
    if(typeof data.id!=="string" || !Array.isArray(data.orderTypes) || data.orderTypes.some(t=>!["session:ChatGPT Plus","session:ChatGPT Pro","account:ChatGPT Plus","account:ChatGPT Pro"].includes(t))) throw new ApiError(400,"订单类型无效。");
    if(!await env.DB.prepare("UPDATE suppliers SET order_types=? WHERE id=? RETURNING id").bind(JSON.stringify([...new Set(data.orderTypes)]),data.id).first()) throw new ApiError(404,"供应商不存在。");
  } else if (["disable","enable","resetPassword"].includes(data.action)) {
    if (typeof data.id!=="string") throw new ApiError(400,"供应商编号无效。");
    let changed;
    if (data.action === "resetPassword") {
      const salt=base64(crypto.getRandomValues(new Uint8Array(16)));
      const hash=await passwordHash(supplierPassword(data.password),salt);
      changed=await env.DB.prepare("UPDATE suppliers SET password_hash=?,password_salt=? WHERE id=? RETURNING id").bind(hash,salt,data.id).first();
    } else {
      changed=await env.DB.prepare("UPDATE suppliers SET disabled=? WHERE id=? RETURNING id").bind(data.action==="disable"?1:0,data.id).first();
    }
    if (!changed) throw new ApiError(404,"未找到此供应商。");
    if (data.action!=="enable") await env.DB.prepare("DELETE FROM supplier_sessions WHERE supplier_id=?").bind(data.id).run();
  } else if (data.action!=="list") throw new ApiError(400,"请选择有效的供应商操作。");
  const rows=await env.DB.prepare("SELECT id,username,name,disabled,created_at,order_types FROM suppliers ORDER BY created_at DESC,id DESC").all();
  return {suppliers:rows.results.map(row=>({id:row.id,username:row.username,name:row.name,disabled:Boolean(row.disabled),createdAt:row.created_at,orderTypes:JSON.parse(row.order_types)}))};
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
    return { method, email: session.email, plaintext: data.sessionInfo, expiresAt: session.expiresAt };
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

function orderView(row, actor = null) {
  const email = row.account_email;
  const canManage = Boolean(actor && (actor.role==="root" || row.supplier_id===actor.supplierId));
  return {
    id: row.order_id, plan: row.plan, rechargeMethod: row.recharge_method,
    email: canManage ? email : email.charAt(0) + "***" + email.slice(email.indexOf("@")),
    customerConfirmedAt:row.customer_confirmed_at||null,status: row.status, createdAt: row.created_at, updatedAt: row.updated_at,
    deliveryStatus: row.delivery_status, hasEvidence:Boolean(row.has_evidence),
    verificationMessage: row.verification_message || "",
    ...(actor ? {
      supplierId:row.supplier_id,canManage,
      baselineReady:Boolean(row.baseline_ready),baselineMessage:row.baseline_message ? (row.baseline_ready ? row.baseline_message : BASELINE_UNAVAILABLE_MESSAGE) : "",
      hasCredential: canManage && Boolean(row.has_session) && ["pending", "processing"].includes(row.status) && row.session_expires_at > new Date().toISOString(),
      credentialExpiresAt: row.session_expires_at,
    } : {}),
  };
}

async function issueVouchers(env, { plan, count, rechargeMethod: selectedMethod }) {
  const db=env.DB;
  const method = rechargeMethod(selectedMethod);
  if (!PLANS.has(plan)) throw new ApiError(400, "请选择有效套餐。");
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new ApiError(400, "每次可生成 1 至 100 张卡密。");
  const codes = Array.from({ length: count }, generateCode);
  const hashes = await Promise.all(codes.map(hashCode));
  const records=await Promise.all(codes.map(async(code,index)=>({hash:hashes[index],cipher:await encryptCredential(env,"voucher:"+hashes[index],code)})));
  await db.prepare("INSERT INTO vouchers(code_hash,plan,issued_at,recharge_method,code_ciphertext) SELECT json_extract(value,'$.hash'),?,?,?,json_extract(value,'$.cipher') FROM json_each(?)").bind(plan,new Date().toISOString(),method,JSON.stringify(records)).run();
  return { codes, plan, rechargeMethod: method };
}

async function getVoucher(db, hash) {
  const voucher = await db.prepare("SELECT " + ORDER_FIELDS + ",voided_at FROM vouchers WHERE code_hash=?")
    .bind(hash).first();
  if (!voucher) throw new ApiError(404, "未找到此卡密，请核对后重试。");
  if(voucher.voided_at) throw new ApiError(410,"此卡密已作废，无法使用。");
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
    "WHERE code_hash=? AND recharge_method=? AND order_id IS NULL AND voided_at IS NULL RETURNING " + ORDER_FIELDS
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

async function getCredential(env, { id }, actor) {
  if (typeof id !== "string" || !/^GPT-[0-9A-F]{32}$/.test(id)) throw new ApiError(400, "订单编号无效。");
  const row = await env.DB.prepare(
    "SELECT status,recharge_method,session_ciphertext,session_expires_at,supplier_id FROM vouchers WHERE order_id=?"
  ).bind(id).first();
  if (!row) throw new ApiError(404, "未找到此订单。");
  assertOrderAccess(row,actor);
  if (!["pending", "processing"].includes(row.status) || !row.session_ciphertext || row.session_expires_at <= new Date().toISOString()) {
    throw new ApiError(409, "此订单没有可读取的有效期内登录凭据。");
  }
  const plaintext = await decryptCredential(env, id, row.session_ciphertext);
  // Recheck after decryption so a concurrent completion cannot release a cleared credential.
  const stillActive = await env.DB.prepare(
    "SELECT order_id FROM vouchers WHERE order_id=? AND status IN ('pending','processing') " +
    "AND session_ciphertext=? AND session_expires_at>? AND (? IS NULL OR supplier_id=?)"
  ).bind(id, row.session_ciphertext, new Date().toISOString(),actor.supplierId,actor.supplierId).first();
  if (!stillActive) throw new ApiError(409, "订单或登录凭据已有变更，请刷新列表。");
  await requireActiveActor(env,actor);
  if (row.recharge_method === "account") {
    const account = JSON.parse(plaintext);
    return {
      rechargeMethod: "account", email: account.email, password: account.password,
      twoFactorSecret: account.twoFactorSecret, expiresAt: row.session_expires_at,
    };
  }
  let accessToken=plaintext;try{const parsed=JSON.parse(plaintext);if(parsed && typeof parsed.accessToken==="string")accessToken=parsed.accessToken;}catch{}
  return { rechargeMethod: "session", sessionInfo:plaintext, accessToken, expiresAt: row.session_expires_at };
}

function isStatus(value) {
  return typeof value === "string" && Object.hasOwn(TRANSITIONS, value);
}

async function listOrders(db, { status, rechargeMethod: method, limit = 100, cursor, scope="all" }, actor) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ApiError(400, "每页订单数应在 1 至 100 之间。");
  const where = ["order_id IS NOT NULL"];
  const args = [];
  if (!["all","queue","mine"].includes(scope)) throw new ApiError(400,"订单范围无效。");
  if (actor.role==="supplier") {
    where.push("(supplier_id=? OR (supplier_id IS NULL AND status='pending' AND EXISTS (SELECT 1 FROM suppliers s,json_each(s.order_types) p WHERE s.id=? AND s.disabled=0 AND p.value=vouchers.recharge_method||':'||vouchers.plan)))");
    args.push(actor.supplierId,actor.supplierId);
  }
  if (scope==="queue") where.push("supplier_id IS NULL AND status='pending'");
  if (scope==="mine") { where.push("supplier_id=?");args.push(actor.supplierId); }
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
  const orders = result.results.slice(0, limit).map(row => orderView(row, actor));
  const last = orders.at(-1);
  const countRow=await db.prepare(
    "SELECT count(*) AS total,coalesce(sum(status='pending'),0) AS pending,coalesce(sum(status='processing'),0) AS processing,"+
    "coalesce(sum(status='completed'),0) AS completed,coalesce(sum(status='failed'),0) AS failed,"+
    "coalesce(sum(delivery_status='verifying'),0) AS verifying,coalesce(sum(supplier_id IS NULL AND status='pending'),0) AS queue,"+
    "coalesce(sum(supplier_id=?),0) AS mine FROM vouchers WHERE order_id IS NOT NULL " +
    "AND (? IS NULL OR supplier_id=? OR (supplier_id IS NULL AND status='pending' AND EXISTS (SELECT 1 FROM suppliers s,json_each(s.order_types) p WHERE s.id=? AND s.disabled=0 AND p.value=vouchers.recharge_method||':'||vouchers.plan)))"
  ).bind(actor.supplierId,actor.supplierId,actor.supplierId,actor.supplierId).first();
  return { orders, nextCursor: result.results.length > limit ? last.createdAt + "/" + last.id : null, counts:countRow,role:actor.role,supplierId:actor.supplierId };
}

function assertOrderAccess(row, actor) {
  if (actor.role!=="root" && row.supplier_id!==actor.supplierId) throw new ApiError(403,"仅订单所属供应商可以处理此订单。");
}

async function managedOrder(db,id,actor) {
  if (typeof id!=="string" || !/^GPT-[0-9A-F]{32}$/.test(id)) throw new ApiError(400,"订单编号无效。");
  const row=await db.prepare("SELECT "+ORDER_FIELDS+",evidence_key,evidence_content_type FROM vouchers WHERE order_id=?").bind(id).first();
  if (!row) throw new ApiError(404,"未找到此订单。");
  assertOrderAccess(row,actor);
  return row;
}

async function claimOrder(env,{id},actor) {
  if (actor.role!=="supplier") throw new ApiError(400,"请使用供应商账号领取订单，管理员可指派订单。");
  if (typeof id!=="string") throw new ApiError(400,"订单编号无效。");
  const row=await env.DB.prepare(
    "UPDATE vouchers SET supplier_id=?,status='processing',updated_at=? WHERE order_id=? AND supplier_id IS NULL AND status='pending' " +
    "AND EXISTS (SELECT 1 FROM suppliers s,json_each(s.order_types) p WHERE s.id=? AND s.disabled=0 AND p.value=vouchers.recharge_method||':'||vouchers.plan) RETURNING "+ORDER_FIELDS
  ).bind(actor.supplierId,new Date().toISOString(),id,actor.supplierId).first();
  if (!row) throw new ApiError(409,"此订单已被领取或状态已有变更。");
  return {order:orderView(row,actor)};
}

async function assignOrder(env,{id,supplierId},actor) {
  requireRoot(actor);
  const row=await managedOrder(env.DB,id,actor);
  if (supplierId!==null && typeof supplierId!=="string") throw new ApiError(400,"请选择供应商或取消指派。");
  if (supplierId && !await env.DB.prepare("SELECT s.id FROM suppliers s,json_each(s.order_types) p WHERE s.id=? AND s.disabled=0 AND p.value=?").bind(supplierId,row.recharge_method+":"+row.plan).first()) throw new ApiError(400,"供应商不存在、已禁用或未获此类型授权。");
  const updated=await env.DB.prepare(
    "UPDATE vouchers SET supplier_id=?,status=?,updated_at=? WHERE order_id=? AND status IN ('pending','processing','failed') " +
    "AND (delivery_status!='verifying' OR verification_expires_at<=?) AND (baseline_token IS NULL OR baseline_expires_at<=?) AND supplier_id IS ? RETURNING "+ORDER_FIELDS
  ).bind(supplierId,supplierId?"processing":"pending",new Date().toISOString(),id,new Date().toISOString(),new Date().toISOString(),row.supplier_id).first();
  if (!updated) throw new ApiError(409,"订单正在核验或状态已变更，暂时无法指派。");
  return {order:orderView(updated,actor)};
}

async function invokeVerifier(env,input) {
  let timer;
  try {
    if(typeof env.verifySubscription!=="function") throw new Error("Verifier not configured");
    return await Promise.race([
      env.verifySubscription(input),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error("Verifier timeout")),15000);}),
    ]);
  } finally {clearTimeout(timer);}
}

async function recordBaseline(env,{id},actor) {
  const row=await managedOrder(env.DB,id,actor);
  if(row.recharge_method!=="session" || row.baseline_ready) return {order:orderView(row,actor)};
  if(!["pending","processing"].includes(row.status)) throw new ApiError(409,"当前订单无法记录充值前状态。");
  const credential=await getCredential(env,{id},actor);
  const lock=crypto.randomUUID();
  const started=await env.DB.prepare(
    "UPDATE vouchers SET baseline_token=?,baseline_expires_at=?,baseline_message=NULL WHERE order_id=? AND supplier_id IS ? " +
    "AND status IN ('pending','processing') AND verify_baseline IS NULL AND (baseline_token IS NULL OR baseline_expires_at<=?) RETURNING order_id"
  ).bind(lock,new Date(Date.now()+30000).toISOString(),id,row.supplier_id,new Date().toISOString()).first();
  if(!started) throw new ApiError(409,"正在记录充值前状态，请稍后刷新。");
  let baseline=null;
  try {
    const result=await invokeVerifier(env,{accessToken:credential.accessToken,email:row.account_email,plan:row.plan,orderId:id,phase:"baseline"});
    const snapshot=result?.snapshot;
    if(snapshot && typeof snapshot.active==="boolean" && typeof snapshot.plan==="string") {
      baseline=JSON.stringify({active:snapshot.active,plan:snapshot.plan,startTime:snapshot.startTime??null,expiresAt:snapshot.expiresAt??null});
    }
  } catch { baseline=null; }
  const stillAuthorized=await actorActive(env,actor);
  if(!stillAuthorized) baseline=null;
  const updated=await env.DB.prepare(
    "UPDATE vouchers SET verify_baseline=?,baseline_token=NULL,baseline_expires_at=NULL,baseline_message=?,updated_at=? " +
    "WHERE order_id=? AND baseline_token=? AND supplier_id IS ? AND (?=0 OR "+ACTIVE_ACTOR_SQL+") RETURNING "+ORDER_FIELDS
  ).bind(baseline,baseline?"已记录充值前订阅状态。":BASELINE_UNAVAILABLE_MESSAGE,new Date().toISOString(),id,lock,row.supplier_id,baseline?1:0,...actorSqlArgs(actor)).first();
  if(!updated) {
    await env.DB.prepare("UPDATE vouchers SET baseline_token=NULL,baseline_expires_at=NULL WHERE order_id=? AND baseline_token=?").bind(id,lock).run();
    throw new ApiError(409,"订单或登录状态已变更，请刷新列表。");
  }
  if(!stillAuthorized) throw new ApiError(401,"登录凭据已失效，请重新登录。");
  return {order:orderView(updated,actor)};
}

async function evidence(env, request, actor) {
  const id=new URL(request.url).searchParams.get("id");
  const row=await managedOrder(env.DB,id,actor);
  if (!env.BUCKET) throw new ApiError(503,"截图存储尚未配置。");
  if (request.method==="GET") {
    if (!row.evidence_key) throw new ApiError(404,"此订单尚未上传交付截图。");
    const object=await env.BUCKET.get(row.evidence_key);
    if (!object) throw new ApiError(404,"截图暂时无法读取。");
    await managedOrder(env.DB,id,actor);
    await requireActiveActor(env,actor);
    return new Response(object.body,{headers:{"Content-Type":row.evidence_content_type,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Content-Disposition":"inline"}});
  }
  if (!["pending","processing"].includes(row.status)) throw new ApiError(409,"仅待处理或处理中订单可以上传截图。");
  const type=request.headers.get("content-type")?.split(";")[0];
  if (!["image/png","image/jpeg","image/webp"].includes(type)) throw new ApiError(415,"请上传 PNG、JPEG 或 WebP 图片。");
  const reader=request.body?.getReader();
  if (!reader) throw new ApiError(400,"请选择交付截图。");
  const chunks=[];let size=0;
  while(true) {
    const {done,value}=await reader.read();
    if(done) break;
    size+=value.length;
    if(size>5*1024*1024) {await reader.cancel();throw new ApiError(413,"截图不得超过 5MB。");}
    chunks.push(value);
  }
  const bytes=new Uint8Array(size);let offset=0;
  for(const chunk of chunks) {bytes.set(chunk,offset);offset+=chunk.length;}
  const matches = type==="image/png" ? size>=24 && [137,80,78,71,13,10,26,10].every((n,i)=>bytes[i]===n)
    : type==="image/jpeg" ? size>=4 && bytes[0]===255 && bytes[1]===216 && bytes[2]===255
    : size>=16 && new TextDecoder().decode(bytes.slice(0,4))==="RIFF" && new TextDecoder().decode(bytes.slice(8,12))==="WEBP";
  if(!matches) throw new ApiError(400,"文件内容与图片类型不匹配。");
  const key="evidence/"+id+"/"+crypto.randomUUID();
  await env.BUCKET.put(key,bytes,{httpMetadata:{contentType:type}});
  let updated;
  try {
    await requireActiveActor(env,actor);
    updated=await env.DB.prepare(
      "UPDATE vouchers SET evidence_key=?,evidence_content_type=?,updated_at=? WHERE order_id=? AND status IN ('pending','processing') " +
      "AND supplier_id IS ? AND evidence_key IS ? AND (delivery_status!='verifying' OR verification_expires_at<=?) AND "+ACTIVE_ACTOR_SQL+" RETURNING "+ORDER_FIELDS
    ).bind(key,type,new Date().toISOString(),id,row.supplier_id,row.evidence_key,new Date().toISOString(),...actorSqlArgs(actor)).first();
    if(!updated) throw new ApiError(409,"订单状态已有变更，请刷新后重试。");
  } catch(error) {
    await env.BUCKET.delete(key).catch(()=>{});
    throw error;
  }
  if(row.evidence_key) await env.BUCKET.delete(row.evidence_key).catch(()=>{});
  return response({evidence:true,order:orderView(updated,actor)});
}

async function completeOrder(env, row, actor, manualSuccess=false) {
  if(row.status==="completed") return {order:orderView(row,actor)};
  if(!["pending","processing"].includes(row.status)) throw new ApiError(409,"请先将订单恢复到待处理状态。");
  if(row.recharge_method==="account" || manualSuccess) {
    if(!row.evidence_key || !env.BUCKET || !await env.BUCKET.get(row.evidence_key)) throw new ApiError(400,"确认充值成功前必须上传交付截图。");
    await requireActiveActor(env,actor);
    const finished=await env.DB.prepare(
      "UPDATE vouchers SET status='completed',delivery_status='completed',session_ciphertext=NULL,session_expires_at=NULL,verification_message=?,updated_at=? " +
      "WHERE order_id=? AND status IN ('pending','processing') AND (delivery_status!='verifying' OR verification_expires_at<=?) AND supplier_id IS ? AND evidence_key=? AND "+ACTIVE_ACTOR_SQL+" RETURNING "+ORDER_FIELDS
    ).bind(manualSuccess?"供应商已凭交付截图确认充值成功。":null,new Date().toISOString(),row.order_id,new Date().toISOString(),row.supplier_id,row.evidence_key,...actorSqlArgs(actor)).first();
    if(!finished) throw new ApiError(409,"订单状态已有变更，请刷新列表。");
    return {order:orderView(finished,actor)};
  }
  const credential=await getCredential(env,{id:row.order_id},actor);
  const baselineRow=await env.DB.prepare("SELECT verify_baseline FROM vouchers WHERE order_id=?").bind(row.order_id).first();
  if(!baselineRow?.verify_baseline) throw new ApiError(409,"缺少充值前订阅记录，无法确认充值已到账。");
  const lock=crypto.randomUUID();
  const started=await env.DB.prepare(
    "UPDATE vouchers SET status='processing',delivery_status='verifying',verification_token=?,verification_expires_at=?,verification_message=NULL,updated_at=? " +
    "WHERE order_id=? AND status IN ('pending','processing') AND supplier_id IS ? " +
    "AND (delivery_status!='verifying' OR verification_expires_at<=?) RETURNING "+ORDER_FIELDS
  ).bind(lock,new Date(Date.now()+30000).toISOString(),new Date().toISOString(),row.order_id,row.supplier_id,new Date().toISOString()).first();
  if(!started) throw new ApiError(409,"订单正在核验或状态已有变更，请稍后刷新。");
  let active=false;
  try {
    const result=await invokeVerifier(env,{accessToken:credential.accessToken,email:row.account_email,plan:row.plan,orderId:row.order_id,
      phase:"completion",baseline:JSON.parse(baselineRow.verify_baseline)});
    active=result?.active===true && (!result.plan || result.plan===row.plan);
  } catch { active=false; }
  const stillAuthorized=await actorActive(env,actor);
  if(!stillAuthorized) active=false;
  const changed=await env.DB.prepare(
    "UPDATE vouchers SET status=?,delivery_status=?,verification_token=NULL,verification_expires_at=NULL,verification_message=?,updated_at=?, " +
    "session_ciphertext=CASE WHEN ? THEN NULL ELSE session_ciphertext END,session_expires_at=CASE WHEN ? THEN NULL ELSE session_expires_at END " +
    "WHERE order_id=? AND verification_token=? AND supplier_id IS ? AND (?=0 OR "+ACTIVE_ACTOR_SQL+") RETURNING "+ORDER_FIELDS
  ).bind(active?"completed":"processing",active?"completed":"verification_failed",
    active?"已核验订阅状态。":"暂未确认订阅已生效，请核对后重试。",new Date().toISOString(),active?1:0,active?1:0,row.order_id,lock,row.supplier_id,active?1:0,...actorSqlArgs(actor)).first();
  if(!changed) {
    await env.DB.prepare("UPDATE vouchers SET delivery_status='verification_failed',verification_token=NULL,verification_expires_at=NULL WHERE order_id=? AND verification_token=?").bind(row.order_id,lock).run();
    throw new ApiError(409,"核验期间订单或登录状态已变更，请刷新列表。");
  }
  if(!stillAuthorized) throw new ApiError(401,"登录凭据已失效，请重新登录。");
  return {order:orderView(changed,actor)};
}

async function updateOrder(env, { id, status, manualSuccess }, actor) {
  const db=env.DB;
  if (typeof id !== "string" || !/^GPT-[0-9A-F]{32}$/.test(id)) throw new ApiError(400, "订单编号无效。");
  if (!isStatus(status)) throw new ApiError(400, "请选择有效的订单状态。");
  const current = await managedOrder(db,id,actor);
  if(current.baseline_expires_at>new Date().toISOString()) throw new ApiError(409,"正在记录充值前状态，请稍后重试。");
  if(status==="completed") return completeOrder(env,current,actor,manualSuccess===true);
  if(current.delivery_status==="verifying" && current.verification_expires_at>new Date().toISOString()) throw new ApiError(409,"订单正在核验，请稍后重试。");
  if (current.status === status) return { order: orderView(current, actor) };
  if (!TRANSITIONS[current.status].includes(status)) throw new ApiError(409, "此订单当前状态无法执行此操作，请刷新列表。");
  const updated = await db.prepare(
    "UPDATE vouchers SET status=?,updated_at=?,delivery_status='none',verification_token=NULL,verification_expires_at=NULL,verification_message=NULL " +
    "WHERE order_id=? AND status=? AND supplier_id IS ? AND (delivery_status!='verifying' OR verification_expires_at<=?) RETURNING " + ORDER_FIELDS
  ).bind(status,new Date().toISOString(),id,current.status,current.supplier_id,new Date().toISOString()).first();
  if (!updated) throw new ApiError(409, "订单状态已有变更，请刷新列表。");
  return { order: orderView(updated, actor) };
}

export async function handleApi(request, env) {
  try {
    const path = new URL(request.url).pathname;
    if (!ROUTES.has(path)) throw new ApiError(404, "接口不存在。");
    if (request.method !== "POST" && !(path==="/api/admin/evidence" && request.method==="GET")) throw new ApiError(405, "请使用 POST 提交。");
    if (!env.DB) throw new ApiError(503, "数据库暂未连接，请稍后重试。");
    const actor=path.startsWith("/api/admin/") && path!=="/api/admin/login"?await requireAdmin(request,env):null;
    // Supplier sessions may use only explicitly shared order-workflow routes.
    if(actor?.role==="supplier" && !new Set(["/api/admin/me","/api/admin/logout","/api/admin/orders","/api/admin/claim","/api/admin/baseline","/api/admin/update","/api/admin/credential","/api/admin/evidence"]).has(path)) requireRoot(actor);
    if(path==="/api/admin/evidence") return await evidence(env,request,actor);
    const data = await readData(request);
    await env.DB.prepare(
      "UPDATE vouchers SET session_ciphertext=NULL,session_expires_at=NULL WHERE session_expires_at<=?"
    ).bind(new Date().toISOString()).run();
    if(path==="/api/supplier/login") return response(await supplierLogin(env,data,request));
    if(path==="/api/admin/login") return response(await adminLogin(env,data,request));
    if(path==="/api/admin/me") return response({role:actor.role,supplierId:actor.supplierId,name:actor.name});
    if(path==="/api/admin/logout") {
      const sessions = actor.role === "root" ? "admin_sessions" : "supplier_sessions";
      await env.DB.prepare("DELETE FROM " + sessions + " WHERE token_hash=?").bind(actor.tokenHash).run();
      return response({ok:true});
    }
    if(path==="/api/admin/inventory") {
      requireRoot(actor);
      if(data.action==="void") {
        if(typeof data.reference!=="string" || !/^[a-f0-9]{64}$/.test(data.reference))throw new ApiError(400,"卡密编号无效。");
        const changed=await env.DB.prepare("UPDATE vouchers SET voided_at=? WHERE code_hash=? AND order_id IS NULL AND voided_at IS NULL RETURNING code_hash").bind(new Date().toISOString(),data.reference).first();
        if(!changed)throw new ApiError(409,"卡密不存在、已兑换或已作废。");
      } else if(data.action && data.action!=="list") throw new ApiError(400,"卡密操作无效。");
      const page=Number.isSafeInteger(data.page)&&data.page>0?Math.min(data.page,100000):1;
      const pageSize=data.pageSize===undefined?50:data.pageSize;
      if(![1,5,10,15,20,50,100].includes(pageSize))throw new ApiError(400,"每页数量无效。");
      const conditions=[],args=[];
      if(data.filter==="used")conditions.push("order_id IS NOT NULL");
      if(data.filter==="unused")conditions.push("order_id IS NULL AND voided_at IS NULL");
      if(data.filter==="voided")conditions.push("voided_at IS NOT NULL");
      if(data.code){args.push(await hashCode(data.code));conditions.push("code_hash=?");}
      const where=conditions.length?" WHERE "+conditions.join(" AND "):"";
      const summary=await env.DB.prepare("SELECT count(*) AS total,coalesce(sum(order_id IS NULL AND voided_at IS NULL),0) AS unused,coalesce(sum(order_id IS NOT NULL),0) AS used,coalesce(sum(voided_at IS NOT NULL),0) AS voided FROM vouchers").first();
      const records=await env.DB.prepare("SELECT code_hash,code_ciphertext,voided_at,plan,recharge_method,issued_at,order_id,status FROM vouchers"+where+" ORDER BY issued_at DESC,code_hash DESC LIMIT ? OFFSET ?").bind(...args,pageSize+1,(page-1)*pageSize).all();
      const output=await Promise.all(records.results.slice(0,pageSize).map(async r=>({reference:r.code_hash,code:r.code_ciphertext?await decryptCredential(env,"voucher:"+r.code_hash,r.code_ciphertext):null,voidedAt:r.voided_at,plan:r.plan,rechargeMethod:r.recharge_method,issuedAt:r.issued_at,orderId:r.order_id,status:r.status})));
      return response({summary,page,pageSize,hasNext:records.results.length>pageSize,records:output});
    }
    if(path==="/api/admin/pricing") {
      requireRoot(actor);
      if(data.action==="save") {
        const currency=data.currency??"CNY";if(!["CNY","USD"].includes(currency))throw new ApiError(400,"币种无效。");
        if(!["session:ChatGPT Plus","session:ChatGPT Pro","account:ChatGPT Plus","account:ChatGPT Pro"].includes(data.orderType))throw new ApiError(400,"订单类型无效。");
        const amounts=[data.sale,data.extraCost];
        if(amounts.some(v=>typeof v!=="string"||!/^\d{1,7}(\.\d{1,2})?$/.test(v)||Number(v)>1000000))throw new ApiError(400,"请输入有效金额，最多两位小数。");
        await env.DB.prepare("INSERT INTO product_pricing(order_type,sale_cents,extra_cost_cents,currency) VALUES(?,?,?,?) ON CONFLICT(order_type) DO UPDATE SET sale_cents=excluded.sale_cents,extra_cost_cents=excluded.extra_cost_cents,currency=excluded.currency").bind(data.orderType,Math.round(Number(data.sale)*100),Math.round(Number(data.extraCost)*100),currency).run();
      }else if(data.action!=="list")throw new ApiError(400,"操作无效。");
      return response({pricing:(await env.DB.prepare("SELECT * FROM product_pricing ORDER BY order_type").all()).results});
    }
    if(path==="/api/admin/password") {
      requireRoot(actor);
      if(typeof data.currentPassword!=="string" || data.currentPassword.length>128 || typeof data.newPassword!=="string" || data.newPassword.length<10 || data.newPassword.length>128)throw new ApiError(400,"请输入当前密码，新密码需要 10 至 128 个字符。");
      if(data.newPassword!==data.confirmPassword)throw new ApiError(400,"两次输入的新密码不一致。");
      await limitLoginAttempts(env,request,"root-password","password-change:");
      const admin=await env.DB.prepare("SELECT password_hash,password_salt FROM administrators WHERE id='root'").first();
      if(await passwordHash(data.currentPassword,admin.password_salt)!==admin.password_hash)throw new ApiError(400,"当前密码不正确。");
      if(data.currentPassword===data.newPassword)throw new ApiError(400,"新密码不能与当前密码相同。");
      const salt=base64(crypto.getRandomValues(new Uint8Array(16))),hash=await passwordHash(data.newPassword,salt);
      const changed=await env.DB.prepare("UPDATE administrators SET password_hash=?,password_salt=? WHERE id='root' AND password_salt=? AND "+ACTIVE_ACTOR_SQL+" RETURNING id").bind(hash,salt,admin.password_salt,...actorSqlArgs(actor)).first();
      if(!changed)throw new ApiError(409,"登录状态或密码已变更，请重新登录。");
      return response({ok:true});
    }
    if(path==="/api/admin/analytics") {requireRoot(actor);const result=await analytics(env.DB,data);if(!result)throw new ApiError(400,"请选择有效日期范围，跨度最多 366 天。");return response(result);}
    if(path==="/api/admin/settlements") {
      requireRoot(actor);
      if(typeof data.supplierId!=="string" || !await env.DB.prepare("SELECT id FROM suppliers WHERE id=?").bind(data.supplierId).first()) throw new ApiError(400,"供应商无效。");
      const types=["session:ChatGPT Plus","session:ChatGPT Pro","account:ChatGPT Plus","account:ChatGPT Pro"];
      const currency=data.currency??"CNY";if(!["CNY","USD"].includes(currency))throw new ApiError(400,"币种无效。");
      if(data.action==="rate") {
        if(!types.includes(data.orderType) || typeof data.amount!=="string" || !/^\d{1,7}(\.\d{1,2})?$/.test(data.amount)) throw new ApiError(400,"请输入有效的人民币单价，最多两位小数。");
        const cents=Math.round(Number(data.amount)*100);if(cents>100000000) throw new ApiError(400,"单价超出范围。");
        await env.DB.prepare("INSERT INTO supplier_rates(supplier_id,order_type,amount_cents,currency) VALUES(?,?,?,?) ON CONFLICT(supplier_id,order_type) DO UPDATE SET amount_cents=excluded.amount_cents,currency=excluded.currency").bind(data.supplierId,data.orderType,cents,currency).run();
      } else if(data.action==="pay") {
        if((!Number.isSafeInteger(data.expectedDue)||data.expectedDue<=0) || typeof data.day!=="string" || !/^\d{4}-\d{2}-\d{2}$/.test(data.day) || typeof data.reference!=="string" || !data.reference.trim() || data.reference.length>200) throw new ApiError(400,"请选择结算日期并填写付款流水号。");
        const result=await env.DB.prepare("UPDATE supplier_earnings SET paid_at=?,payment_reference=? WHERE supplier_id=? AND business_day=? AND amount_cents IS NOT NULL AND paid_at IS NULL AND currency=? AND (SELECT coalesce(sum(e.amount_cents),0) FROM supplier_earnings e WHERE e.supplier_id=? AND e.business_day=? AND e.paid_at IS NULL AND e.currency=?)=? RETURNING order_id").bind(new Date().toISOString(),data.reference.trim(),data.supplierId,data.day,currency,data.supplierId,data.day,currency,data.expectedDue).all();
        if(!result.results.length) throw new ApiError(409,"没有可登记的未付款订单。");
      } else if(data.action!=="list") throw new ApiError(400,"结算操作无效。");
      const rates=await env.DB.prepare("SELECT order_type,amount_cents,currency FROM supplier_rates WHERE supplier_id=?").bind(data.supplierId).all();
      const days=await env.DB.prepare("SELECT business_day,currency,count(*) AS total,sum(amount_cents IS NULL) AS unpriced,coalesce(sum(amount_cents),0) AS earned,coalesce(sum(CASE WHEN paid_at IS NOT NULL THEN amount_cents ELSE 0 END),0) AS paid,coalesce(sum(CASE WHEN paid_at IS NULL THEN amount_cents ELSE 0 END),0) AS due FROM supplier_earnings WHERE supplier_id=? GROUP BY business_day,currency ORDER BY business_day DESC,currency").bind(data.supplierId).all();
      const records=await env.DB.prepare("SELECT * FROM supplier_earnings WHERE supplier_id=? ORDER BY completed_at DESC LIMIT 200").bind(data.supplierId).all();
      return response({rates:rates.results,days:days.results,records:records.results});
    }
    if(path==="/api/admin/suppliers") return response(await manageSuppliers(env,data,actor));
    if(path==="/api/admin/claim") return response(await claimOrder(env,data,actor));
    if(path==="/api/admin/assign") return response(await assignOrder(env,data,actor));
    if(path==="/api/admin/baseline") return response(await recordBaseline(env,data,actor));
    if (path === "/api/admin/vouchers") {requireRoot(actor);return response(await issueVouchers(env, data), 201);}
    if (path === "/api/admin/orders") return response(await listOrders(env.DB, data,actor));
    if (path === "/api/admin/update") return response(await updateOrder(env, data,actor));
    if (path === "/api/admin/credential") return response(await getCredential(env, data,actor));
    const hash = await hashCode(data.code);
    if(path==="/api/orders/confirm") {
      const row=await getVoucher(env.DB,hash);
      if(!row.order_id || row.status!=="completed")throw new ApiError(409,"商家完成充值后才能确认到账。");
      if(data.id!==row.order_id)throw new ApiError(400,"订单不匹配，请重新查询。");
      await env.DB.prepare("UPDATE vouchers SET customer_confirmed_at=coalesce(customer_confirmed_at,?) WHERE code_hash=? AND order_id=? AND status='completed'").bind(new Date().toISOString(),hash,row.order_id).run();
      return response({order:orderView(await getVoucher(env.DB,hash))});
    }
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
