import http from "node:http";
import { join } from "node:path";
import { dispatch } from "../server/dispatch.mjs";
import { handleApi } from "../server/api.mjs";
import { readAssets } from "./assets.mjs";
import { openDatabase } from "./sqlite.mjs";
import { adminKey, sessionEncryptionKey, dataDirectory, keyFile } from "./settings.mjs";

const key = adminKey();
const encryptionKey = sessionEncryptionKey();
const DB = openDatabase(join(dataDirectory, "orders.sqlite"));
const port = Number(process.env.PORT || 8787);
const base = "http://127.0.0.1:" + port;
const server = http.createServer(async (incoming, outgoing) => {
  try {
    const allowedHosts = new Set(["127.0.0.1:" + port, "localhost:" + port]);
    if (!allowedHosts.has(incoming.headers.host)) {
      outgoing.writeHead(403).end();
      return;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of incoming) {
      size += chunk.length;
      if (size > 65536) { outgoing.writeHead(413).end(); return; }
      chunks.push(chunk);
    }
    const request = new Request("http://" + incoming.headers.host + incoming.url, {
      method: incoming.method, headers: incoming.headers,
      body: chunks.length ? Buffer.concat(chunks) : undefined
    });
    const assets = new URL(request.url).pathname.startsWith("/api/") ? {} : await readAssets();
    const result = await dispatch(request, {
      DB, ADMIN_TOKEN: key, SESSION_ENCRYPTION_KEY: encryptionKey
    }, handleApi, assets);
    outgoing.writeHead(result.status, Object.fromEntries(result.headers));
    outgoing.end(Buffer.from(await result.arrayBuffer()));
  } catch {
    if (!outgoing.headersSent) outgoing.writeHead(400);
    outgoing.end();
  }
});
server.listen(port, "127.0.0.1", () => {
  console.log("充值中心 " + base + "/");
  console.log("管理后台 " + base + "/admin");
  if (!process.env.ADMIN_TOKEN) console.log("管理员密钥文件 " + keyFile);
});
process.on("SIGINT", () => server.close(() => { DB.close(); process.exit(0); }));
