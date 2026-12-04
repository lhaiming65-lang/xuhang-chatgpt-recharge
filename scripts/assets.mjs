import { readdir, readFile } from "node:fs/promises";

export const root = new URL("../", import.meta.url);
export async function readAssets() {
  const directory = new URL("public/", root);
  const entries = await readdir(directory, { withFileTypes: true });
  const assets = {};
  for (const file of entries) {
    if (file.isFile() && /^[a-z0-9_-]+\.(html|css|js|svg)$/i.test(file.name)) {
      assets["/" + file.name] = await readFile(new URL(file.name, directory), "utf8");
    }
  }
  return assets;
}
