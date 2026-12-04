import { mkdir, writeFile } from "node:fs/promises";

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const databaseId = process.env.CLOUDFLARE_D1_DATABASE_ID;

if (!/^[a-f0-9]{32}$/i.test(accountId || "")) {
  throw new Error("Set CLOUDFLARE_ACCOUNT_ID to the Cloudflare account ID.");
}
if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(databaseId || "")) {
  throw new Error("Set CLOUDFLARE_D1_DATABASE_ID to the production D1 database ID.");
}

const config = {
  name: "xuhang-chatgpt-recharge",
  account_id: accountId,
  main: "../dist/server/index.js",
  compatibility_date: "2026-12-05",
  workers_dev: true,
  d1_databases: [{
    binding: "DB",
    database_name: "xuhang-recharge",
    database_id: databaseId,
    migrations_dir: "../server",
  }],
  r2_buckets: [{
    binding: "BUCKET",
    bucket_name: "xuhang-recharge-evidence",
  }],
};

const directory = new URL("../.wrangler/", import.meta.url);
await mkdir(directory, { recursive: true });
await writeFile(new URL("deploy.json", directory), JSON.stringify(config, null, 2) + "\n");
console.log("Cloudflare deployment configuration prepared.");
