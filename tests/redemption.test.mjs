import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleApi } from "../server/api.mjs";
import { dispatch } from "../server/dispatch.mjs";
import { openDatabase } from "../scripts/sqlite.mjs";

function syntheticToken(email, overrides = {}) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  return encode({ alg: "RS256", typ: "JWT" }) + "." + encode({
    email, exp: Math.floor(Date.now() / 1000) + 3600, ...overrides
  }) + "." + randomBytes(32).toString("base64url");
}

function sessionData(code, email = "alice@example.com") {
  return { code, rechargeMethod: "session", sessionInfo: JSON.stringify({
    accessToken: syntheticToken(email), user: { email }
  }), consent: true };
}

async function testVerifier({phase}) {
  return phase==="baseline" ? {snapshot:{active:false,plan:"free",startTime:null,expiresAt:null}} : {active:true};
}

async function prepareBaseline(env,id) {
  env.verifySubscription=testVerifier;
  const response=await handleApi(new Request("https://shop.test/api/admin/baseline",{
    method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+env.ADMIN_TOKEN},body:JSON.stringify({id})
  }),env);
  assert.equal(response.status,200);
  assert.equal((await response.json()).order.baselineReady,true);
}

test("发卡、并发核销、进度查询和持久化", async t => {
  const dir = mkdtempSync(join(tmpdir(), "recharge-test-"));
  const filename = join(dir, "orders.sqlite");
  const env = { DB: openDatabase(filename), ADMIN_TOKEN: randomBytes(32).toString("hex"), SESSION_ENCRYPTION_KEY: randomBytes(32).toString("hex") };
  env.verifySubscription = testVerifier;
  t.after(() => { env.DB.close(); rmSync(dir, { recursive: true, force: true }); });
  async function post(path, data, { admin, origin } = {}) {
    const headers = { "Content-Type": "application/json" };
    if (admin) headers.Authorization = "Bearer " + env.ADMIN_TOKEN;
    if (origin) headers.Origin = origin;
    const response = await dispatch(new Request("https://shop.test/api/" + path, {
      method: "POST", headers, body: JSON.stringify(data)
    }), env, handleApi, {});
    return { status: response.status, headers: response.headers, data: await response.json().catch(() => null) };
  }
  const issue = { plan: "ChatGPT Plus", count: 3, rechargeMethod: "session" };
  assert.equal((await post("admin/vouchers", issue)).status, 401);
  assert.equal((await post("admin/vouchers", issue, { admin:true, origin:"https://elsewhere.test" })).status, 403);
  const issued = await post("admin/vouchers", issue, { admin:true });
  assert.equal(issued.status, 201);
  const [code, spare] = issued.data.codes;
  assert.equal((await post("voucher/check", { code, rechargeMethod: "session" })).data.order, null);
  assert.equal((await post("orders/lookup", { code:spare })).status, 404);
  const data = sessionData(code);
  assert.equal((await post("orders/preview", { ...data, consent:false })).status, 400);
  const preview = await post("orders/preview", data);
  assert.equal(preview.data.email, "alice@example.com");
  assert.equal(preview.data.order, null);
  assert.equal((await env.DB.prepare("SELECT count(*) AS count FROM vouchers WHERE order_id IS NOT NULL").first()).count, 0);
  const requests = await Promise.all(Array.from({length:6}, () => post("orders/create", data)));
  for (const result of requests) {
    assert.equal(result.status, 200);
    assert.equal(result.data.order.id, requests[0].data.order.id);
    assert.equal(result.data.order.status, "pending");
    assert.equal(result.data.order.email, "a***@example.com");
  }
  assert.equal((await post("orders/create", sessionData(code, "bob@example.com"))).data.order.id, requests[0].data.order.id);
  await post("orders/create", sessionData(spare, "bob@example.com"));
  const firstPage = (await post("admin/orders", { limit:1 }, { admin:true })).data;
  const secondPage = (await post("admin/orders", { limit:1, cursor:firstPage.nextCursor }, { admin:true })).data;
  assert.equal(secondPage.nextCursor, null);
  assert.notEqual(firstPage.orders[0].id, secondPage.orders[0].id);
  const id = requests[0].data.order.id;
  const token = JSON.parse(data.sessionInfo).accessToken;
  const stored = await env.DB.prepare("SELECT * FROM vouchers WHERE order_id=?").bind(id).first();
  assert(!JSON.stringify(stored).includes(token));
  assert(stored.session_ciphertext.startsWith("v1."));
  assert.equal((await post("admin/credential", { id })).status, 401);
  await prepareBaseline(env,id);
  const retrieved = await post("admin/credential", { id }, { admin:true });
  assert.equal(retrieved.data.accessToken, token);
  assert.equal(retrieved.headers.get("cache-control"), "no-store");
  assert(!JSON.stringify(firstPage).includes(token));
  assert(!JSON.stringify((await post("orders/lookup", { code })).data).includes(token));
  for (const status of ["processing","failed","pending","processing","completed"]) {
    const updated = await post("admin/update", { id, status }, { admin:true });
    assert.equal(updated.data.order.status, status);
    assert.equal(updated.data.order.email, "alice@example.com");
    assert.equal(updated.data.order.hasCredential, ["pending","processing"].includes(status));
  }
  assert.equal((await post("admin/credential", { id }, { admin:true })).status, 409);
  assert.equal((await env.DB.prepare("SELECT session_ciphertext FROM vouchers WHERE order_id=?").bind(id).first()).session_ciphertext, null);
  assert.equal((await post("admin/update", { id, status:"pending" }, { admin:true })).status, 409);
  env.DB.close();
  env.DB = openDatabase(filename);
  assert.equal((await post("orders/lookup", { code })).data.order.status, "completed");
});

test("历史库升级、登录信息解析和凭据的有效期与绑定", async t => {
  const dir = mkdtempSync(join(tmpdir(), "recharge-upgrade-"));
  const filename = join(dir, "orders.sqlite");
  const oldCode = "GPT-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA";
  const oldId = "GPT-" + "A".repeat(32);
  const legacy = new DatabaseSync(filename);
  legacy.exec(readFileSync(new URL("../server/001_initial.sql", import.meta.url), "utf8"));
  legacy.prepare("INSERT INTO vouchers VALUES (?,?,?,?,?,?,?,?)").run(
    createHash("sha256").update(oldCode.replaceAll("-", "")).digest("hex"), "ChatGPT Plus", "2026-01-01T00:00:00.000Z",
    oldId, "legacy@example.com", "pending", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"
  );
  legacy.exec("PRAGMA user_version=1");
  legacy.close();
  const env = { DB: openDatabase(filename), ADMIN_TOKEN: randomBytes(32).toString("hex"), SESSION_ENCRYPTION_KEY: randomBytes(32).toString("hex") };
  t.after(() => { env.DB.close(); rmSync(dir, { recursive: true, force: true }); });
  async function post(path, data, admin = false) {
    const headers = { "Content-Type": "application/json" };
    if (admin) headers.Authorization = "Bearer " + env.ADMIN_TOKEN;
    const res = await handleApi(new Request("https://shop.test/api/" + path, {
      method:"POST", headers, body:JSON.stringify(data)
    }), env);
    return { status:res.status, data:await res.json() };
  }
  assert.equal((await env.DB.prepare("PRAGMA user_version").first()).user_version, 5);
  assert.equal((await post("orders/lookup", { code:oldCode })).data.order.id, oldId);
  assert.equal((await post("orders/create", { code:oldCode, rechargeMethod:"session", email:"legacy@example.com" })).data.order.id, oldId);
  const legacyRow = (await post("admin/orders", {}, true)).data.orders[0];
  assert.equal(legacyRow.hasCredential, false);
  assert.equal(legacyRow.credentialExpiresAt, null);
  const codes = (await post("admin/vouchers", { plan:"ChatGPT Plus",count:4,rechargeMethod:"session" }, true)).data.codes;
  const data = sessionData(codes[0]);
  assert.equal((await post("orders/create", { code:codes[0],rechargeMethod:"session",email:"alice@example.com" })).status, 400);
  assert.equal((await post("orders/preview", { ...data, sessionInfo:"{}" })).status, 400);
  assert.equal((await post("orders/preview", { ...data, sessionInfo:"opaque-token-with-no-account-email" })).status, 400);
  assert.equal((await post("orders/preview", { ...data, sessionInfo:"x".repeat(70000) })).status, 413);
  assert.equal((await post("orders/preview", { ...data, sessionInfo:syntheticToken("alice@example.com", { exp:1 }) })).status, 400);
  assert.equal((await post("orders/preview", { ...data, sessionInfo:JSON.stringify({
    accessToken:syntheticToken("alice@example.com"), user:{ email:"different@example.com" }
  }) })).status, 400);
  assert.equal((await post("orders/preview", { ...data, sessionInfo:syntheticToken(undefined, {
    "https://api.openai.com/profile":{ email:"alice@example.com" }
  }) })).data.email, "alice@example.com");
  const opaque = randomBytes(64).toString("hex");
  const raw = syntheticToken("raw@example.com");
  const first = (await post("orders/create", { ...data, sessionInfo:JSON.stringify({accessToken:opaque,user:{email:"opaque@example.com"}}) })).data.order;
  const second = (await post("orders/create", {code:codes[1],rechargeMethod:"session",sessionInfo:raw,consent:true})).data.order;
  await prepareBaseline(env,first.id);
  await prepareBaseline(env,second.id);
  assert.equal((await post("admin/credential", {id:first.id},true)).data.accessToken, opaque);
  assert.equal((await post("admin/credential", {id:second.id},true)).data.accessToken, raw);
  const stored = await env.DB.prepare("SELECT session_ciphertext,session_expires_at FROM vouchers WHERE order_id=?").bind(first.id).first();
  assert(Date.parse(stored.session_expires_at) <= Date.now() + 86400000);
  await env.DB.prepare("UPDATE vouchers SET session_ciphertext=? WHERE order_id=?").bind(stored.session_ciphertext,second.id).run();
  const tampered = await post("admin/credential", {id:second.id},true);
  assert.equal(tampered.status, 503);
  assert(!JSON.stringify(tampered).includes(opaque));
  await env.DB.prepare("UPDATE vouchers SET session_expires_at='2000-01-01T00:00:00.000Z' WHERE order_id=?").bind(first.id).run();
  assert.equal((await post("admin/credential", {id:first.id},true)).status, 409);
  assert.equal((await env.DB.prepare("SELECT session_ciphertext FROM vouchers WHERE order_id=?").bind(first.id).first()).session_ciphertext, null);
  const key = env.SESSION_ENCRYPTION_KEY;
  delete env.SESSION_ENCRYPTION_KEY;
  assert.equal((await post("orders/create", sessionData(codes[2]))).status, 503);
  assert.equal((await post("voucher/check", {code:codes[2],rechargeMethod:"session"})).data.order, null);
  env.SESSION_ENCRYPTION_KEY = key;
});

test("账号通道加密、双通道并发核销及凭据清理", async t => {
  const dir = mkdtempSync(join(tmpdir(), "recharge-account-"));
  const env = {
    DB: openDatabase(join(dir, "orders.sqlite")), ADMIN_TOKEN: randomBytes(32).toString("hex"),
    SESSION_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
  };
  t.after(() => { env.DB.close(); rmSync(dir, { recursive: true, force: true }); });
  async function post(path, data, admin = false) {
    const headers = { "Content-Type": "application/json" };
    if (admin) headers.Authorization = "Bearer " + env.ADMIN_TOKEN;
    const response = await handleApi(new Request("https://shop.test/api/" + path, {
      method: "POST", headers, body: JSON.stringify(data),
    }), env);
    return { status: response.status, data: await response.json() };
  }
  const { codes } = (await post("admin/vouchers", {plan:"ChatGPT Plus",count:5,rechargeMethod:"account"}, true)).data;
  const account = {
    email:"synthetic-account@example.com", password:"  synthetic password  ",
    twoFactorSecret:"jbsw-y3dp ehpk3pxp",
  };
  const data = { code:codes[0],rechargeMethod:"account",account,consent:true };
  assert.equal((await post("orders/preview", {...data,consent:false})).status, 400);
  const invalids = [
    {...account, password:""}, {...account,password:"x".repeat(1025)},
    {...account,twoFactorSecret:"123456"}, {...account,twoFactorSecret:"INVALID-SECRET-0189"},
    {...account,twoFactorSecret:"A".repeat(17)}, {...account,twoFactorSecret:"A".repeat(16)+"="},
    {...account,email:"not-an-email"},
  ];
  for (const invalid of invalids) {
    const res = await post("orders/preview", {...data,account:invalid});
    assert.equal(res.status, 400);
    assert(!JSON.stringify(res).includes(account.password));
  }
  assert.equal((await post("orders/preview", {...data,rechargeMethod:"unexpected"})).status, 400);
  const preview = (await post("orders/preview", data)).data;
  assert.deepEqual(preview, {plan:"ChatGPT Plus",email:account.email,rechargeMethod:"account",order:null});
  assert.equal((await post("voucher/check", {code:data.code,rechargeMethod:"account"})).data.order, null);
  const created = (await post("orders/create", data)).data.order;
  assert.equal(created.rechargeMethod, "account");
  assert.equal(created.email, "s***@example.com");
  const stored = await env.DB.prepare("SELECT * FROM vouchers WHERE order_id=?").bind(created.id).first();
  assert(!JSON.stringify(stored).includes(account.password));
  assert(!JSON.stringify(stored).includes("JBSWY3DPEHPK3PXP"));
  assert.equal((await post("admin/credential", {id:created.id})).status, 401);
  const opened = (await post("admin/credential", {id:created.id}, true)).data;
  assert.equal(opened.rechargeMethod, "account");
  assert.equal(opened.email, account.email);
  assert.equal(opened.password, account.password);
  assert.equal(opened.twoFactorSecret, "JBSWY3DPEHPK3PXP");
  assert(Date.parse(opened.expiresAt) <= Date.now() + 86400000);
  const list = (await post("admin/orders", {rechargeMethod:"account"}, true)).data;
  assert.equal(list.orders.length, 1);
  assert.equal(list.orders[0].rechargeMethod, "account");
  for (const res of [created, preview, list, (await post("orders/lookup", {code:data.code})).data]) {
    assert(!JSON.stringify(res).includes(account.password));
    assert(!JSON.stringify(res).includes("JBSWY3DPEHPK3PXP"));
  }
  const mixed = await Promise.all(Array.from({length:8}, (_,index) => post("orders/create", index % 2
    ? sessionData(codes[1], "session-race@example.com") : {...data,code:codes[1]})));
  const winner = mixed[0].data.order;
  for (const [index,res] of mixed.entries()) {
    assert.equal(res.status, index % 2 ? 409 : 200);
    if (index % 2 === 0) {
      assert.equal(res.data.order.id, winner.id);
      assert.equal(res.data.order.rechargeMethod, "account");
    }
  }
  const credentials = (await post("admin/credential", {id:winner.id}, true)).data;
  assert.equal(credentials.rechargeMethod, winner.rechargeMethod);
  assert.equal((await env.DB.prepare("SELECT count(*) AS count FROM vouchers WHERE order_id=?").bind(winner.id).first()).count, 1);
  env.BUCKET={get:async()=>({body:new Uint8Array(24)})};
  await env.DB.prepare("UPDATE vouchers SET evidence_key='synthetic-test-proof',evidence_content_type='image/png' WHERE order_id=?").bind(created.id).run();
  await post("admin/update", {id:created.id,status:"completed"}, true);
  assert.equal((await post("admin/credential", {id:created.id}, true)).status, 409);
  assert.equal((await env.DB.prepare("SELECT session_ciphertext FROM vouchers WHERE order_id=?").bind(created.id).first()).session_ciphertext, null);
  await env.DB.prepare("UPDATE vouchers SET session_expires_at='2000-01-01T00:00:00.000Z' WHERE order_id=?").bind(winner.id).run();
  assert.equal((await post("admin/credential", {id:winner.id}, true)).status, 409);
  assert.equal((await env.DB.prepare("SELECT session_ciphertext FROM vouchers WHERE order_id=?").bind(winner.id).first()).session_ciphertext, null);
  const key = env.SESSION_ENCRYPTION_KEY;
  delete env.SESSION_ENCRYPTION_KEY;
  assert.equal((await post("orders/create", {...data,code:codes[2]})).status, 503);
  assert.equal((await post("voucher/check", {code:codes[2],rechargeMethod:"account"})).data.order, null);
  env.SESSION_ENCRYPTION_KEY = key;
  const padded = (await post("orders/create", {
    ...data,code:codes[3],account:{...account,twoFactorSecret:"A".repeat(18)+"======"}
  })).data.order;
  assert.equal((await post("admin/credential", {id:padded.id}, true)).data.twoFactorSecret, "A".repeat(18));
});

test("v2 历史 Token 密文升级后继续读取", async t => {
  const dir = mkdtempSync(join(tmpdir(), "recharge-v2-"));
  const filename = join(dir, "orders.sqlite");
  const keyBytes = randomBytes(32);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const id = "GPT-" + "B".repeat(32);
  const token = "synthetic-v2-token-" + randomBytes(24).toString("hex");
  const iv = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:new TextEncoder().encode(id)}, key, new TextEncoder().encode(token));
  const stored = "v1." + iv.toString("base64") + "." + Buffer.from(ciphertext).toString("base64");
  const legacy = new DatabaseSync(filename);
  for (const migration of ["001_initial.sql","002_session.sql"]) {
    legacy.exec(readFileSync(new URL("../server/" + migration, import.meta.url), "utf8"));
  }
  const now = new Date().toISOString();
  legacy.prepare("INSERT INTO vouchers VALUES (?,?,?,?,?,?,?,?,?,?)").run(
    "synthetic-old-hash", "ChatGPT Plus", now, id, "legacy@example.com", "pending", now, now,
    stored, new Date(Date.now()+3600000).toISOString(),
  );
  legacy.exec("PRAGMA user_version=2");
  legacy.close();
  const env = {DB:openDatabase(filename),ADMIN_TOKEN:randomBytes(32).toString("hex"),SESSION_ENCRYPTION_KEY:keyBytes.toString("hex")};
  t.after(() => {env.DB.close();rmSync(dir,{recursive:true,force:true});});
  const row = await env.DB.prepare("SELECT recharge_method,session_ciphertext FROM vouchers WHERE order_id=?").bind(id).first();
  assert.equal(row.recharge_method, "session");
  assert.equal(row.session_ciphertext, stored);
  await prepareBaseline(env,id);
  const response = await handleApi(new Request("https://shop.test/api/admin/credential", {
    method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+env.ADMIN_TOKEN},body:JSON.stringify({id}),
  }), env);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.rechargeMethod, "session");
  assert.equal(data.accessToken, token);
});

test("发卡永久绑定通道、历史保留与数据库防覆盖", async t => {
  const dir = mkdtempSync(join(tmpdir(), "recharge-lock-"));
  const filename = join(dir, "orders.sqlite");
  const oldUnused = "GPT-CCCCC-CCCCC-CCCCC-CCCCC-CCCCC";
  const oldAccount = "GPT-DDDDD-DDDDD-DDDDD-DDDDD-DDDDD";
  const hash = code => createHash("sha256").update(code.replaceAll("-", "")).digest("hex");
  const legacy = new DatabaseSync(filename);
  for (const migration of ["001_initial.sql","002_session.sql","003_account.sql"]) {
    legacy.exec(readFileSync(new URL("../server/" + migration, import.meta.url), "utf8"));
  }
  const now = new Date().toISOString();
  const oldOrderId = "GPT-" + "C".repeat(32);
  legacy.prepare("INSERT INTO vouchers(code_hash,plan,issued_at) VALUES (?,?,?)").run(hash(oldUnused),"ChatGPT Plus",now);
  legacy.prepare("INSERT INTO vouchers(code_hash,plan,issued_at,recharge_method,order_id,account_email,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(hash(oldAccount),"ChatGPT Pro",now,"account",oldOrderId,"old-account@example.com","completed",now,now);
  legacy.exec("PRAGMA user_version=3");
  legacy.close();
  const env = { DB:openDatabase(filename),ADMIN_TOKEN:randomBytes(32).toString("hex"),SESSION_ENCRYPTION_KEY:randomBytes(32).toString("hex") };
  t.after(() => {env.DB.close();rmSync(dir,{recursive:true,force:true});});
  async function post(path, data, admin=false) {
    const headers = {"Content-Type":"application/json"};
    if (admin) headers.Authorization="Bearer "+env.ADMIN_TOKEN;
    const response=await handleApi(new Request("https://shop.test/api/"+path,{method:"POST",headers,body:JSON.stringify(data)}),env);
    return {status:response.status,data:await response.json()};
  }
  assert.equal((await post("voucher/check",{code:oldUnused,rechargeMethod:"session"})).data.rechargeMethod,"session");
  assert.equal((await post("voucher/check",{code:oldUnused,rechargeMethod:"account"})).status,409);
  assert.equal((await post("orders/lookup",{code:oldAccount})).data.order.rechargeMethod,"account");
  assert.equal((await post("voucher/check",{code:oldAccount,rechargeMethod:"session"})).status,409);
  const issue={plan:"ChatGPT Plus",count:2};
  for(const invalid of [undefined,null,"","unknown"]) {
    assert.equal((await post("admin/vouchers",{...issue,rechargeMethod:invalid},true)).status,400);
  }
  assert.equal((await env.DB.prepare("SELECT count(*) AS count FROM vouchers").first()).count,2);
  const issuedSession=(await post("admin/vouchers",{...issue,rechargeMethod:"session"},true)).data;
  const issuedAccount=(await post("admin/vouchers",{...issue,rechargeMethod:"account"},true)).data;
  assert.equal(issuedSession.rechargeMethod,"session");
  assert.equal(issuedAccount.rechargeMethod,"account");
  assert.equal(new Set([...issuedSession.codes,...issuedAccount.codes]).size,4);
  const submissions=[
    sessionData(issuedSession.codes[0]),
    {code:issuedAccount.codes[0],rechargeMethod:"account",consent:true,account:{
      email:"locked@example.com",password:"synthetic locked password",twoFactorSecret:"JBSWY3DPEHPK3PXP"
    }},
  ];
  const orderIds=[];
  for(const data of submissions) {
    const wrong=data.rechargeMethod==="session"?"account":"session";
    assert.equal((await post("voucher/check",{code:data.code})).status,400);
    for(const path of ["voucher/check","orders/preview","orders/create"]) {
      const result=await post(path,{...data,rechargeMethod:wrong});
      assert.equal(result.status,409);
      assert.equal(result.data.order,undefined);
    }
    const checked=(await post("voucher/check",{code:data.code,rechargeMethod:data.rechargeMethod})).data;
    assert.equal(checked.rechargeMethod,data.rechargeMethod);
    assert.equal(checked.order,null);
    const created=await post("orders/create",data);
    assert.equal(created.status,200);
    orderIds.push(created.data.order.id);
    for(const path of ["voucher/check","orders/preview","orders/create"]) {
      const result=await post(path,{...data,rechargeMethod:wrong});
      assert.equal(result.status,409);
      assert.equal(result.data.order,undefined);
    }
    assert.equal((await post("orders/create",data)).data.order.id,created.data.order.id);
    assert.equal((await post("orders/lookup",{code:data.code})).data.order.id,created.data.order.id);
  }
  const boundHash=hash(issuedSession.codes[0]);
  for(const [column,value] of [
    ["code_hash","new-synthetic-hash"],["plan","ChatGPT Pro"],["recharge_method","account"],["issued_at","2000-01-01T00:00:00.000Z"],
  ]) {
    await assert.rejects(() => env.DB.prepare("UPDATE vouchers SET "+column+"=? WHERE code_hash=?").bind(value,boundHash).run());
  }
  await env.DB.prepare("UPDATE vouchers SET code_hash=code_hash,plan=plan,recharge_method=recharge_method,issued_at=issued_at,order_id=order_id WHERE code_hash=?").bind(boundHash).run();
  await assert.rejects(() => env.DB.prepare("DELETE FROM vouchers WHERE code_hash=?").bind(boundHash).run());
  await assert.rejects(() => env.DB.prepare("INSERT OR REPLACE INTO vouchers(code_hash,plan,recharge_method,issued_at) VALUES (?,?,?,?)")
    .bind(boundHash,"ChatGPT Pro","account",now).run());
  await assert.rejects(() => env.DB.prepare("UPDATE vouchers SET order_id=NULL WHERE code_hash=?").bind(boundHash).run());
  await assert.rejects(() => env.DB.prepare("UPDATE vouchers SET order_id=? WHERE code_hash=?").bind("GPT-"+"D".repeat(32),boundHash).run());
  // REPLACE can delete a row through either unique constraint; both conflicts must be guarded.
  await assert.rejects(() => env.DB.prepare(
    "INSERT OR REPLACE INTO vouchers(code_hash,plan,issued_at,recharge_method,order_id,account_email,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)"
  ).bind("replacement-synthetic-hash","ChatGPT Plus",now,"session",orderIds[0],"replacement@example.com","pending",now,now).run());
  await assert.rejects(() => env.DB.prepare(
    "UPDATE OR REPLACE vouchers SET order_id=?,account_email=?,status='pending',created_at=?,updated_at=? WHERE code_hash=?"
  ).bind(orderIds[0],"replacement@example.com",now,now,hash(issuedSession.codes[1])).run());
  await assert.rejects(() => env.DB.prepare("UPDATE OR REPLACE vouchers SET code_hash=? WHERE code_hash=?")
    .bind(boundHash,hash(issuedSession.codes[1])).run());
  const rowId=(await env.DB.prepare("SELECT rowid FROM vouchers WHERE code_hash=?").bind(boundHash).first()).rowid;
  await assert.rejects(() => env.DB.prepare("UPDATE OR REPLACE vouchers SET rowid=? WHERE code_hash=?")
    .bind(rowId,hash(issuedSession.codes[1])).run());
  await assert.rejects(() => env.DB.prepare("INSERT OR REPLACE INTO vouchers(rowid,code_hash,plan,issued_at,recharge_method) VALUES (?,?,?,?,?)")
    .bind(rowId,"synthetic-rowid-replacement","ChatGPT Plus",now,"session").run());
  for (const invalidRowId of [-2,-1,0]) {
    await assert.rejects(() => env.DB.prepare("INSERT INTO vouchers(rowid,code_hash,plan,issued_at) VALUES (?,?,?,?)")
      .bind(invalidRowId,"synthetic-negative-rowid","ChatGPT Plus",now).run());
  }
  assert.equal((await env.DB.prepare("SELECT count(*) AS count FROM vouchers").first()).count,6);
  assert.equal((await post("orders/lookup",{code:issuedSession.codes[0]})).data.order.id,orderIds[0]);
  assert.equal((await post("orders/lookup",{code:oldAccount})).data.order.id,oldOrderId);
  assert.equal((await post("admin/update",{id:orderIds[0],status:"processing"},true)).status,200);
  await prepareBaseline(env,orderIds[0]);
  assert.equal((await post("admin/update",{id:orderIds[0],status:"completed"},true)).status,200);
});
