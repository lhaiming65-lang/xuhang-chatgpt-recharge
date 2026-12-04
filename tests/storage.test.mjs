import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localBucket } from "../scripts/bucket.mjs";

test("Local private evidence persists across adapters and matches the R2 response shape", async t => {
  const directory = await mkdtemp(join(tmpdir(), "recharge-evidence-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const key = "evidence/GPT-" + "1".repeat(32) + "/" + "2".repeat(36);
  const bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const first = localBucket(directory);
  assert.equal(await first.get(key), null);
  await first.put(key, bytes, { httpMetadata: { contentType: "image/png" } });
  const reopened = localBucket(directory);
  const evidence = await reopened.get(key);
  assert.deepEqual(new Uint8Array(await new Response(evidence.body).arrayBuffer()), bytes);
  assert.equal(evidence.httpMetadata.contentType, "image/png");
  await assert.rejects(reopened.put("../outside", bytes));
  await reopened.delete(key);
  assert.equal(await first.get(key), null);
});
