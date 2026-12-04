import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { handleApi, initializeAdmin } from "../server/api.mjs";

export async function loginTestAdmin(env) {
  const account = { username: "test_admin", password: randomBytes(24).toString("base64url") };
  await initializeAdmin(env, account);
  const response = await handleApi(new Request("https://shop.test/api/admin/login", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(account),
  }), env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.role, "root");
  env.testAdminToken = result.token;
}
