import assert from "node:assert/strict";
import { readFile, mkdir, writeFile, copyFile } from "node:fs/promises";
import { readAssets, root } from "./assets.mjs";

const file = path => new URL(path, root);
const pieces = ["server/analytics.mjs", "server/verification.mjs", "server/api.mjs", "server/dispatch.mjs"];
const code = await Promise.all(pieces.map(path => readFile(file(path), "utf8")));
const assets = await readAssets();
assert(assets["/index.html"] && assets["/admin.html"], "Missing page");
const bundle = code.join("\n").replace('import { analytics } from "./analytics.mjs";', "") + "\nconst publicAssets = " + JSON.stringify(assets)
  + ";\nexport default { fetch(request, env) { return dispatch(request, { ...env, verifySubscription }, handleApi, publicAssets); } };\n";
const worker = await import("data:text/javascript;base64," + Buffer.from(bundle).toString("base64"));
assert.equal(typeof worker.default.fetch, "function");
await mkdir(file("dist/server/"), { recursive: true });
await mkdir(file("dist/.openai/drizzle/meta/"), { recursive: true });
await writeFile(file("dist/server/index.js"), bundle);
await copyFile(file(".openai/hosting.json"), file("dist/.openai/hosting.json"));
await copyFile(file("server/001_initial.sql"), file("dist/.openai/drizzle/0000_recharge.sql"));
await copyFile(file("server/002_session.sql"), file("dist/.openai/drizzle/0001_session.sql"));
await copyFile(file("server/003_account.sql"), file("dist/.openai/drizzle/0002_account.sql"));
await copyFile(file("server/004_voucher_lock.sql"), file("dist/.openai/drizzle/0003_voucher_lock.sql"));
await copyFile(file("server/005_supplier.sql"), file("dist/.openai/drizzle/0004_supplier.sql"));
await copyFile(file("server/006_admin.sql"), file("dist/.openai/drizzle/0005_admin.sql"));
await copyFile(file("server/007_supplier_permissions.sql"), file("dist/.openai/drizzle/0006_supplier_permissions.sql"));
await copyFile(file("server/008_settlement.sql"), file("dist/.openai/drizzle/0007_settlement.sql"));
await copyFile(file("server/009_voucher_admin.sql"), file("dist/.openai/drizzle/0008_voucher_admin.sql"));
await copyFile(file("server/010_profit.sql"), file("dist/.openai/drizzle/0009_profit.sql"));
await copyFile(file("server/011_currency.sql"), file("dist/.openai/drizzle/0010_currency.sql"));
await copyFile(file("server/012_customer_confirmation.sql"), file("dist/.openai/drizzle/0011_customer_confirmation.sql"));
await writeFile(file("dist/.openai/drizzle/meta/_journal.json"), JSON.stringify({
  version:"7", dialect:"sqlite",
  entries:[
    {idx:0,version:"6",when:1796342400000,tag:"0000_recharge",breakpoints:true},
    {idx:1,version:"6",when:1796396400000,tag:"0001_session",breakpoints:true},
    {idx:2,version:"6",when:1796400000000,tag:"0002_account",breakpoints:true},
    {idx:3,version:"6",when:1796403600000,tag:"0003_voucher_lock",breakpoints:true},
    {idx:4,version:"6",when:1796407200000,tag:"0004_supplier",breakpoints:true},
    {idx:5,version:"6",when:1796493600000,tag:"0005_admin",breakpoints:true},
    {idx:6,version:"6",when:1796572800000,tag:"0006_supplier_permissions",breakpoints:true},
    {idx:7,version:"6",when:1796659200000,tag:"0007_settlement",breakpoints:true},
    {idx:8,version:"6",when:1796745600000,tag:"0008_voucher_admin",breakpoints:true},
    {idx:9,version:"6",when:1796832000000,tag:"0009_profit",breakpoints:true},
    {idx:10,version:"6",when:1796918400000,tag:"0010_currency",breakpoints:true},
    {idx:11,version:"6",when:1797004800000,tag:"0011_customer_confirmation",breakpoints:true}
  ]
}));
console.log("Built and validated the Worker and database migration.");
