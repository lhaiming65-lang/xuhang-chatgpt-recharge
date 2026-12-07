import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { handleApi, initializeAdmin } from "../server/api.mjs";
import { openDatabase } from "../scripts/sqlite.mjs";

function setup(t, extra = {}) {
  const env = { DB:openDatabase(":memory:"),SESSION_ENCRYPTION_KEY:randomBytes(32).toString("hex"),...extra };
  t.after(() => env.DB.close());
  async function post(path, data = {}, token) {
    const headers = {"Content-Type":"application/json"};
    if (token) headers.Authorization = "Bearer " + token;
    const response = await handleApi(new Request("https://shop.test/api/" + path, {
      method:"POST",headers,body:JSON.stringify(data)
    }),env);
    return {status:response.status,headers:response.headers,data:await response.json()};
  }
  return {env,post};
}

const credentials = {username:"synthetic_admin",password:" synthetic admin password "};

test("管理员空库初始化采用服务端配置，重复和并发启动不会覆盖",async t => {
  const {env,post} = setup(t);
  assert.equal((await post("admin/login",credentials)).status,503);
  assert.equal((await env.DB.prepare("SELECT count(*) AS count FROM administrators").first()).count,0);
  await assert.rejects(initializeAdmin(env,{username:"a",password:"short"}));
  const created = await Promise.all([
    initializeAdmin(env,credentials),
    initializeAdmin(env,credentials),
  ]);
  assert.equal(created.filter(result=>result.created).length,1);
  const row = await env.DB.prepare("SELECT * FROM administrators").first();
  assert.equal(row.id,"root");
  assert.equal(row.username,credentials.username);
  assert(!JSON.stringify(row).includes(credentials.password));
  const unchanged = await initializeAdmin(env,{username:"different_admin",password:"different synthetic password"});
  assert.equal(unchanged.created,false);
  assert.equal(unchanged.username,credentials.username);
  assert.deepEqual(await env.DB.prepare("SELECT * FROM administrators").first(),row);
  assert.equal((await initializeAdmin(env)).created,false);
  assert.equal((await post("admin/login",{username:"different_admin",password:"different synthetic password"})).status,401);
  assert.equal((await post("admin/login",credentials)).status,200);
});

test("管理员账号密码登录、过期、注销和密码版本撤销",async t => {
  const oldKey = randomBytes(32).toString("hex");
  const {env,post} = setup(t,{ADMIN_USERNAME:credentials.username,ADMIN_PASSWORD:credentials.password,ADMIN_TOKEN:oldKey});
  assert.equal((await post("admin/me",{},oldKey)).status,401);
  assert.equal((await post("admin/login",{...credentials,password:credentials.password.trim()})).status,401);
  const login = await post("admin/login",credentials);
  assert.equal(login.status,200);
  assert.equal(login.data.role,"root");
  assert.equal(login.data.name,"超级管理员");
  assert.equal(login.headers.get("cache-control"),"no-store");
  const token = login.data.token;
  const session = await env.DB.prepare("SELECT * FROM admin_sessions").first();
  assert(!JSON.stringify(session).includes(token));
  assert.equal(session.token_hash,createHash("sha256").update(token).digest("hex"));
  assert(Date.parse(session.expires_at) <= Date.now()+8*60*60*1000);
  assert.equal((await post("admin/me",{},token)).data.role,"root");
  assert.equal((await post("admin/vouchers",{plan:"ChatGPT Plus",count:1,rechargeMethod:"session"},token)).status,201);
  assert.equal((await post("admin/logout",{},token)).status,200);
  assert.equal((await post("admin/me",{},token)).status,401);
  const expired = (await post("admin/login",credentials)).data.token;
  await env.DB.prepare("UPDATE admin_sessions SET expires_at='2000-01-01T00:00:00.000Z'").run();
  assert.equal((await post("admin/me",{},expired)).status,401);
  const previousVersion = (await post("admin/login",credentials)).data.token;
  await env.DB.prepare("UPDATE administrators SET password_salt='synthetic-new-password-version' WHERE id='root'").run();
  assert.equal((await post("admin/me",{},previousVersion)).status,401);
  assert.equal((await post("admin/me",{},oldKey)).status,401);
});

test("管理员与供应商的登录限流和权限各自独立",async t => {
  const {env,post} = setup(t,{ADMIN_USERNAME:credentials.username,ADMIN_PASSWORD:credentials.password});
  const token = (await post("admin/login",credentials)).data.token;
  const supplier = {action:"create",username:"synthetic_supplier",name:"测试供应商",password:"synthetic supplier password"};
  assert.equal((await post("admin/suppliers",supplier,token)).status,200);
  for (let attempt=0;attempt<9;attempt++) {
    assert.equal((await post("admin/login",{...credentials,password:"incorrect password"})).status,401);
  }
  assert.equal((await post("admin/login",credentials)).status,429);
  const supplierLogin = await post("supplier/login",supplier);
  assert.equal(supplierLogin.status,200);
  assert.equal((await post("admin/me",{},supplierLogin.data.token)).data.role,"supplier");
  assert.equal((await post("admin/suppliers",{action:"list"},supplierLogin.data.token)).status,403);
  assert.equal((await post("admin/logout",{},supplierLogin.data.token)).status,200);
  assert.equal((await post("admin/me",{},supplierLogin.data.token)).status,401);
  assert.equal((await post("admin/me",{},token)).status,200);
  await env.DB.prepare("UPDATE supplier_login_attempts SET reset_at='2000-01-01T00:00:00.000Z'").run();
  assert.equal((await post("admin/login",credentials)).status,200);
});

test("管理员在异步订阅核验期间退出后不能提交完成",async t => {
  const {env,post} = setup(t,{ADMIN_USERNAME:credentials.username,ADMIN_PASSWORD:credentials.password});
  const token = (await post("admin/login",credentials)).data.token;
  const code = (await post("admin/vouchers",{plan:"ChatGPT Plus",count:1,rechargeMethod:"session"},token)).data.codes[0];
  const sessionInfo = JSON.stringify({accessToken:"synthetic-token-"+"a".repeat(64),user:{email:"client@example.com"}});
  const order = (await post("orders/create",{code,rechargeMethod:"session",sessionInfo,consent:true})).data.order;
  env.verifySubscription = async ()=>({snapshot:{active:false,plan:"free",startTime:null,expiresAt:null}});
  assert.equal((await post("admin/baseline",{id:order.id},token)).data.order.baselineReady,true);
  let finish;
  let started = false;
  const gate = new Promise(resolve=>{finish=resolve;});
  env.verifySubscription = async ()=>{started=true;return gate;};
  const processing = post("admin/update",{id:order.id,status:"completed"},token);
  while (!started) await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal((await post("admin/logout",{},token)).status,200);
  finish({active:true,plan:"ChatGPT Plus"});
  assert.equal((await processing).status,401);
  const afterLogout = (await post("orders/lookup",{code})).data.order;
  assert.equal(afterLogout.status,"processing");
  assert.equal(afterLogout.deliveryStatus,"verification_failed");
  assert.equal((await post("admin/credential",{id:order.id},token)).status,401);
  const nextToken = (await post("admin/login",credentials)).data.token;
  env.verifySubscription = async ()=>({active:true,plan:"ChatGPT Plus"});
  assert.equal((await post("admin/update",{id:order.id,status:"completed"},nextToken)).data.order.status,"completed");
});

test("管理员修改密码验证旧密码并撤销所有旧会话",async t=>{
 const {env,post}=setup(t);await initializeAdmin(env,credentials);
 const first=(await post("admin/login",credentials)).data.token,second=(await post("admin/login",credentials)).data.token;
 const payload={currentPassword:credentials.password,newPassword:"new synthetic password",confirmPassword:"new synthetic password"};
 assert.equal((await post("admin/password",payload)).status,401);
 assert.equal((await post("admin/password",{...payload,currentPassword:"incorrect"},first)).status,400);
 assert.equal((await post("admin/password",{...payload,confirmPassword:"different"},first)).status,400);
 assert.equal((await post("admin/password",payload,first)).status,200);
 for(const token of [first,second])assert.equal((await post("admin/me",{},token)).status,401);
 assert.equal((await post("admin/login",credentials)).status,401);
 assert.equal((await post("admin/login",{...credentials,password:payload.newPassword})).status,200);
});
