import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleApi } from "../server/api.mjs";
import { dispatch } from "../server/dispatch.mjs";
import { openDatabase } from "../scripts/sqlite.mjs";

test("发卡、并发核销、进度查询和持久化", async t => {
  const dir = mkdtempSync(join(tmpdir(), "recharge-test-"));
  const filename = join(dir, "orders.sqlite");
  const env = { DB: openDatabase(filename), ADMIN_TOKEN: randomBytes(32).toString("hex") };
  t.after(() => { env.DB.close(); rmSync(dir, { recursive: true, force: true }); });
  async function post(path, data, { admin, origin } = {}) {
    const headers = { "Content-Type": "application/json" };
    if (admin) headers.Authorization = "Bearer " + env.ADMIN_TOKEN;
    if (origin) headers.Origin = origin;
    const response = await dispatch(new Request("https://shop.test/api/" + path, {
      method: "POST", headers, body: JSON.stringify(data)
    }), env, handleApi, {});
    return { status: response.status, data: await response.json().catch(() => null) };
  }
  const issue = { plan: "ChatGPT Plus", count: 3 };
  assert.equal((await post("admin/vouchers", issue)).status, 401);
  assert.equal((await post("admin/vouchers", issue, { admin:true, origin:"https://elsewhere.test" })).status, 403);
  const issued = await post("admin/vouchers", issue, { admin:true });
  assert.equal(issued.status, 201);
  const [code, spare] = issued.data.codes;
  assert.equal((await post("voucher/check", { code })).data.order, null);
  assert.equal((await post("orders/lookup", { code:spare })).status, 404);
  const data = { code, email: "alice@example.com" };
  const requests = await Promise.all(Array.from({length:6}, () => post("orders/create", data)));
  for (const result of requests) {
    assert.equal(result.status, 200);
    assert.equal(result.data.order.id, requests[0].data.order.id);
    assert.equal(result.data.order.status, "pending");
    assert.equal(result.data.order.email, "a***@example.com");
  }
  assert.equal((await post("orders/create", { code, email:"bob@example.com" })).status, 409);
  await post("orders/create", { code:spare, email:"bob@example.com" });
  const firstPage = (await post("admin/orders", { limit:1 }, { admin:true })).data;
  const secondPage = (await post("admin/orders", { limit:1, cursor:firstPage.nextCursor }, { admin:true })).data;
  assert.equal(secondPage.nextCursor, null);
  assert.notEqual(firstPage.orders[0].id, secondPage.orders[0].id);
  const id = requests[0].data.order.id;
  for (const status of ["processing","failed","pending","processing","completed"]) {
    const updated = await post("admin/update", { id, status }, { admin:true });
    assert.equal(updated.data.order.status, status);
    assert.equal(updated.data.order.email, data.email);
  }
  assert.equal((await post("admin/update", { id, status:"pending" }, { admin:true })).status, 409);
  env.DB.close();
  env.DB = openDatabase(filename);
  assert.equal((await post("orders/lookup", { code })).data.order.status, "completed");
});
