import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export const dataDirectory = process.env.RECHARGE_DATA_DIR ||
  join(process.env.LOCALAPPDATA || join(homedir(), ".local", "share"), "XuhangRecharge");
export const adminAccountFile = join(dataDirectory, "admin-account.txt");

export function adminAccount() {
  mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
  if (process.env.ADMIN_USERNAME || process.env.ADMIN_PASSWORD) {
    if (!process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD) throw new Error("请同时配置 ADMIN_USERNAME 和 ADMIN_PASSWORD");
    return { username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD };
  }
  try {
    const account = { username: "admin", password: randomBytes(24).toString("base64url") };
    writeFileSync(adminAccountFile, JSON.stringify(account, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  try {
    const account = JSON.parse(readFileSync(adminAccountFile, "utf8"));
    if (typeof account.username !== "string" || typeof account.password !== "string") throw new Error();
    return account;
  } catch { throw new Error("管理员账号文件内容无效，请检查 admin-account.txt"); }
}

export function sessionEncryptionKey() {
  mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
  if (process.env.SESSION_ENCRYPTION_KEY) {
    if (!/^[a-f0-9]{64}$/i.test(process.env.SESSION_ENCRYPTION_KEY)) {
      throw new Error("SESSION_ENCRYPTION_KEY 必须为 64 位十六进制字符串");
    }
    return process.env.SESSION_ENCRYPTION_KEY;
  }
  const filename = join(dataDirectory, "session-encryption-key.txt");
  try {
    writeFileSync(filename, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const value = readFileSync(filename, "utf8").trim();
  if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error("登录凭据加密密钥文件内容不完整");
  return value;
}
