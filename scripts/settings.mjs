import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export const dataDirectory = process.env.RECHARGE_DATA_DIR ||
  join(process.env.LOCALAPPDATA || join(homedir(), ".local", "share"), "XuhangRecharge");
export const keyFile = join(dataDirectory, "admin-key.txt");

export function adminKey() {
  mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
  if (process.env.ADMIN_TOKEN) {
    if (process.env.ADMIN_TOKEN.length < 24) throw new Error("ADMIN_TOKEN 至少需要 24 个字符");
    return process.env.ADMIN_TOKEN;
  }
  try {
    writeFileSync(keyFile, randomBytes(32).toString("base64url"), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const value = readFileSync(keyFile, "utf8").trim();
  if (value.length < 24) throw new Error("管理员密钥文件内容不完整");
  return value;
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
