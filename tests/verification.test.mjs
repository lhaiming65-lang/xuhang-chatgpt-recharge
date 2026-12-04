import { test } from "node:test";
import assert from "node:assert/strict";
import { verifySubscription } from "../server/verification.mjs";

const now = Date.UTC(2026, 11, 4);
const oldExpiry = "2027-01-01T00:00:00.000Z";
const newExpiry = "2027-02-01T00:00:00.000Z";
const input = { accessToken: "synthetic-token-only", email: "client@example.com", plan: "ChatGPT Plus", baseline: { active: true, plan: "plus", startTime: null, expiresAt: oldExpiry } };
function fixture(overrides = {}) {
  const calls = [];
  const session = { accessToken: "synthetic-token-only", user: { email: input.email } };
  const data = { account_type: "plus", expire_time: newExpiry, start_time: "2026-12-04T00:00:00Z", is_overdue: false, token: session, ...overrides };
  const fetcher = async (url, options) => {
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    const body = JSON.parse(options.body);
    calls.push({ url, body });
    if (url.endsWith("build_json_by_access_token")) {
      assert.deepEqual(body, { accessToken: input.accessToken });
      return Response.json({ code: 200, data: session });
    }
    assert.equal(url, "https://gptserve.freespaces.app/api/subscription/info");
    assert.deepEqual(body, { token: session });
    return Response.json({ code: 200, data });
  };
  return { now, fetcher, calls };
}

test("Session adapter follows observed API envelopes and proves subscription extension", async () => {
  const options = fixture();
  const result = await verifySubscription(input, options);
  assert.equal(result.active, true);
  assert.equal(result.plan, "ChatGPT Plus");
  assert.equal(result.snapshot.expiresAt, newExpiry);
  assert.equal(options.calls.length, 2);
  assert(!JSON.stringify(result).includes(input.accessToken));
  assert(!JSON.stringify(result).includes(input.email));
});

test("Existing Plus alone cannot complete a recharge; free baseline and upgrades are supported", async () => {
  assert.equal((await verifySubscription(input, fixture({ expire_time: oldExpiry }))).active, false);
  assert.equal((await verifySubscription({ ...input, baseline: undefined }, fixture())).active, false);
  const baseline = await verifySubscription({ ...input, phase: "baseline" }, fixture({ account_type: "", expire_time: null, start_time: null }));
  assert.deepEqual(baseline.snapshot, { active: false, plan: "free", startTime: null, expiresAt: null });
  assert.equal((await verifySubscription({ ...input, baseline: baseline.snapshot }, fixture())).active, true);
  assert.equal((await verifySubscription({ ...input, plan: "ChatGPT Pro" }, fixture({ account_type: "pro", expire_time: oldExpiry }))).active, true);
});

test("Wrong plan, overdue, expired, missing dates and unknown response types fail closed", async () => {
  for (const data of [
    { account_type: "pro" }, { account_type: "team" }, { is_overdue: true },
    { is_overdue: undefined }, { expire_time: "2020-01-01" }, { expire_time: null },
    { expire_time: "invalid date" }, { expire_time: 1796342400 },
  ]) assert.equal((await verifySubscription(input, fixture(data))).active, false);
  await assert.rejects(verifySubscription({ ...input, phase: "baseline" }, fixture({ account_type: "unknown" })));
  await assert.rejects(verifySubscription({ ...input, phase: "baseline" }, fixture({ expire_time: null })));
  await assert.rejects(verifySubscription(input, fixture({ token: { user: { email: "other@example.com" } } })));
});

test("External errors, overlarge responses and timeout never leak upstream data", async () => {
  for (const fetcher of [
    async () => Response.json({ code: 500, message: "synthetic-token-only", data: {} }),
    async () => new Response("synthetic-token-only", { status: 503 }),
    async () => new Response("x".repeat(262145)),
    async (_url, options) => new Promise((_, reject) => options.signal.addEventListener("abort", () => reject(new DOMException("synthetic-token-only", "AbortError")), { once: true })),
  ]) {
    await assert.rejects(verifySubscription(input, { fetcher, now, timeoutMs: 20 }), error => !error.message.includes("synthetic-token-only"));
  }
});
