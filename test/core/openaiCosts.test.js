// OpenAI's costs this month (core/openaiCosts.js) against a stubbed fetch: the month's start in the owner's zone, every
// page followed and summed per line item, the hour's cache, no key as "not configured", and a refusal thrown with its
// status and reason but never the key.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { openaiCosts, checkOpenAICosts, monthStart, forgetOpenAICosts } from "../../core/openaiCosts.js";

const KEY = "sk-admin-fake-0123456789abcdef";
const real = process.env.OPENAI_ADMIN_KEY;
after(() => { if (real === undefined) delete process.env.OPENAI_ADMIN_KEY; else process.env.OPENAI_ADMIN_KEY = real; });
beforeEach(() => { process.env.OPENAI_ADMIN_KEY = KEY; forgetOpenAICosts(); });

const NOW = new Date("2026-12-05T10:00:00Z");
const result = (line_item, value, currency = "usd") => ({ object: "organization.costs.result", amount: { value, currency }, line_item, project_id: null });
const bucket = (...results) => ({ object: "bucket", start_time: 0, end_time: 0, results });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// A fetch that answers the pages in turn and keeps what it was asked.
function stub(...answers) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: new URL(url), auth: init.headers.Authorization });
    const a = answers[calls.length - 1];
    if (!a) throw new Error(`no answer for call ${calls.length}`);
    return a instanceof Response ? a : json(a);
  };
  return { fetch, calls };
}

test("the month starts on the 1st at midnight in the owner's zone", () => {
  assert.deepEqual(monthStart(NOW, "UTC"), { month: "2026-12", startTime: Date.UTC(2026, 11, 1) / 1000 });
  // Berlin is UTC+1 in winter: its 1 December begins at 23:00 UTC the day before.
  assert.deepEqual(monthStart(NOW, "Europe/Berlin"), { month: "2026-12", startTime: Date.UTC(2026, 10, 30, 23) / 1000 });
  // Already December in Berlin, still November in UTC.
  assert.equal(monthStart(new Date("2026-11-30T23:30:00Z"), "Europe/Berlin").month, "2026-12");
  // Across a DST change: Berlin's 1 April 2026 is in summer time (UTC+2).
  assert.equal(monthStart(new Date("2026-04-10T12:00:00Z"), "Europe/Berlin").startTime, Date.UTC(2026, 2, 31, 22) / 1000);
});

test("every page is followed and the amounts are summed per line item, largest first", async () => {
  const { fetch, calls } = stub(
    { object: "page", data: [bucket(result("gpt-4o-mini, input", 0.5), result("tts-1", 1.25)), bucket(result("gpt-4o-mini, input", "0.25"))], has_more: true, next_page: "page_2" },
    { object: "page", data: [bucket(result("tts-1", 2), result("whisper-1", 0.004))], has_more: false, next_page: null },
  );
  const r = await openaiCosts({ fetch, now: NOW, tz: "UTC" });
  assert.deepEqual(r, {
    configured: true, month: "2026-12", totalUsd: 4.004,
    items: [{ name: "tts-1", usd: 3.25 }, { name: "gpt-4o-mini, input", usd: 0.75 }, { name: "whisper-1", usd: 0.004 }],
    fetchedAt: NOW.toISOString(),
  });
  assert.equal(calls.length, 2);
  const q = Object.fromEntries(calls[0].url.searchParams);
  assert.deepEqual(q, { start_time: String(Date.UTC(2026, 11, 1) / 1000), bucket_width: "1d", group_by: "line_item", limit: "31" });
  assert.equal(calls[0].url.origin + calls[0].url.pathname, "https://api.openai.com/v1/organization/costs");
  assert.equal(calls[1].url.searchParams.get("page"), "page_2");
  assert.equal(calls[0].auth, `Bearer ${KEY}`);
});

test("the answer is kept for an hour, then read again", async () => {
  const { fetch, calls } = stub(
    { data: [bucket(result("tts-1", 1))], has_more: false },
    { data: [bucket(result("tts-1", 2))], has_more: false },
  );
  assert.equal((await openaiCosts({ fetch, now: NOW, tz: "UTC" })).totalUsd, 1);
  assert.equal((await openaiCosts({ fetch, now: new Date(NOW.getTime() + 59 * 60_000), tz: "UTC" })).totalUsd, 1);
  assert.equal(calls.length, 1);
  assert.equal((await openaiCosts({ fetch, now: new Date(NOW.getTime() + 61 * 60_000), tz: "UTC" })).totalUsd, 2);
});

test("without the Admin key: not configured, and OpenAI is not asked", async () => {
  delete process.env.OPENAI_ADMIN_KEY;
  const { fetch, calls } = stub();
  assert.deepEqual(await openaiCosts({ fetch, now: NOW, tz: "UTC" }), { configured: false });
  assert.equal(calls.length, 0);
});

test("OpenAI's refusal throws with its status and reason, never the key", async () => {
  const { fetch } = stub(json({ error: { message: `Missing scopes: api.usage.read (key ${KEY})` } }, 403));
  await assert.rejects(openaiCosts({ fetch, now: NOW, tz: "UTC" }), (e) => {
    assert.match(e.message, /^OpenAI costs: HTTP 403: Missing scopes: api\.usage\.read/);
    assert.ok(!e.message.includes(KEY));
    return true;
  });
});

test("a long refusal cut where the key stands keeps none of it: masked before it is cut", async () => {
  const { fetch } = stub(json({ error: { message: `${"x".repeat(190)} ${KEY}` } }, 401));
  await assert.rejects(openaiCosts({ fetch, now: NOW, tz: "UTC" }), (e) => !e.message.includes(KEY.slice(0, 9)));
});

test("an amount in another currency, or more pages promised than given, is an error", async () => {
  await assert.rejects(openaiCosts({ fetch: stub({ data: [bucket(result("tts-1", 1, "eur"))], has_more: false }).fetch, now: NOW, tz: "UTC" }), /"eur", not usd/);
  await assert.rejects(openaiCosts({ fetch: stub({ data: [], has_more: true }).fetch, now: NOW, tz: "UTC" }), /has_more without a next_page/);
});

test("the connection's test: a key that reads the costs, a project key, a dead one", async () => {
  assert.deepEqual(await checkOpenAICosts(KEY, { fetch: stub({ data: [], has_more: false }).fetch, now: NOW }), { ok: true, detail: "The key reads the organization's costs." });
  const scoped = await checkOpenAICosts(KEY, { fetch: stub(json({ error: { message: "Missing scopes: api.usage.read" } }, 403)).fetch, now: NOW });
  assert.equal(scoped.ok, false);
  assert.match(scoped.detail, /Admin key/);
  assert.equal((await checkOpenAICosts(KEY, { fetch: stub(json({ error: { message: "bad key" } }, 401)).fetch, now: NOW })).ok, false);
});
