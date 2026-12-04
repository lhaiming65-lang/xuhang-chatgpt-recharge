import { mkdir, writeFile, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export function localBucket(directory) {
  function file(key) {
    if (!/^[a-zA-Z0-9/_-]+(?:\.[a-zA-Z0-9]+)?$/.test(key) || key.includes("..")) {
      throw new Error("Invalid evidence key");
    }
    return join(directory, Buffer.from(key).toString("hex") + ".json");
  }
  return {
    async put(key, body, options = {}) {
      await mkdir(directory, { recursive: true });
      const target = file(key);
      const temporary = target + "." + randomUUID();
      const data = {
        body: Buffer.from(body).toString("base64"),
        httpMetadata: options.httpMetadata || {}
      };
      await writeFile(temporary, JSON.stringify(data), { mode: 0o600 });
      await rename(temporary, target);
    },
    async get(key) {
      try {
        const data = JSON.parse(await readFile(file(key), "utf8"));
        return { body: Buffer.from(data.body, "base64"), httpMetadata: data.httpMetadata };
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },
    async delete(key) {
      await rm(file(key), { force: true });
    }
  };
}
