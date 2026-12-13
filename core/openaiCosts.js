// What OpenAI has cost this calendar month (the owner's time zone), per line item, from the organization's costs API
// (GET /v1/organization/costs). That API wants an Admin key (OPENAI_ADMIN_KEY, Settings › Connections): the project key
// in OPENAI_API_KEY is refused for want of the api.usage.read scope. One read an hour is plenty: the cache keeps the
// answer for that long, per month and key.

import { timezone } from "./identity.js";

const COSTS_URL = "https://api.openai.com/v1/organization/costs";
const CACHE_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 15_000;
// A month is at most 31 daily buckets, one page at limit=31: more pages than this is a loop, not data.
const MAX_PAGES = 10;

let cache = null; // { month, key, at, value }

// The wall-clock time a UTC instant shows in the zone, read back as if it were UTC: its difference to the instant is
// the zone's offset then.
function wallAsUtc(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

// { month: "2026-12", startTime: <unix seconds of the 1st, 00:00 in the zone> } for the month `now` falls in there.
export function monthStart(now, tz) {
  const local = new Date(wallAsUtc(now.getTime(), tz));
  const year = local.getUTCFullYear(), month = local.getUTCMonth() + 1;
  const wall = Date.UTC(year, month - 1, 1);
  // Twice: the offset at the first guess can differ from the one at midnight when a DST change lies between them.
  let t = wall - (wallAsUtc(wall, tz) - wall);
  t = wall - (wallAsUtc(t, tz) - t);
  return { month: `${year}-${String(month).padStart(2, "0")}`, startTime: Math.floor(t / 1000) };
}

// OpenAI's own reason for a refusal, without the key should it ever be echoed.
async function refusal(res, key) {
  let body = "";
  try { body = await res.text(); } catch { /* no body */ }
  let msg = body;
  try { msg = JSON.parse(body)?.error?.message ?? body; } catch { /* not JSON */ }
  // Masked before it is cut: a cut through the key would leave its start unmatched.
  msg = String(msg ?? "").split(key).join("…").replace(/\s+/g, " ").trim().slice(0, 200);
  return Object.assign(new Error(`OpenAI costs: HTTP ${res.status}${msg ? `: ${msg}` : ""}`), { openaiStatus: res.status });
}

async function page(key, params, fetch) {
  const res = await fetch(`${COSTS_URL}?${new URLSearchParams(params)}`, {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw await refusal(res, key);
  return res.json();
}

// Every page's buckets summed: the month's total and each line item's, in USD.
async function readMonth(key, startTime, fetch) {
  const items = new Map();
  let total = 0, next = null;
  for (let n = 0; ; n++) {
    if (n === MAX_PAGES) throw new Error(`OpenAI costs: still more pages after ${MAX_PAGES}`);
    const body = await page(key, { start_time: startTime, bucket_width: "1d", group_by: "line_item", limit: 31, ...(next && { page: next }) }, fetch);
    for (const bucket of body.data ?? []) {
      for (const r of bucket.results ?? []) {
        const { value, currency } = r.amount ?? {};
        if (currency !== "usd") throw new Error(`OpenAI costs: an amount in "${currency}", not usd`);
        const usd = Number(value);
        if (!Number.isFinite(usd)) throw new Error(`OpenAI costs: an amount that is no number (${value})`);
        // Grouped by line item every result names one; one without is still money spent.
        const name = r.line_item ?? "unattributed";
        items.set(name, (items.get(name) ?? 0) + usd);
        total += usd;
      }
    }
    if (!body.has_more) break;
    if (!body.next_page) throw new Error("OpenAI costs: has_more without a next_page");
    next = body.next_page;
  }
  const round = (x) => Math.round(x * 1e6) / 1e6; // the float sums' noise, not cents: small items stay visible
  return {
    totalUsd: round(total),
    items: [...items].map(([name, usd]) => ({ name, usd: round(usd) })).sort((a, b) => b.usd - a.usd),
  };
}

// { configured: false } without the Admin key; else { configured: true, month, totalUsd, items: [{ name, usd }]
// (largest first), fetchedAt }. An HTTP error from OpenAI throws with its status and reason.
export async function openaiCosts({ fetch = globalThis.fetch, now = new Date(), tz = timezone() } = {}) {
  const key = process.env.OPENAI_ADMIN_KEY?.trim();
  if (!key) return { configured: false };
  const { month, startTime } = monthStart(now, tz);
  if (cache && cache.month === month && cache.key === key && now.getTime() - cache.at < CACHE_MS) return cache.value;
  const value = { configured: true, month, ...(await readMonth(key, startTime, fetch)), fetchedAt: now.toISOString() };
  cache = { month, key, at: now.getTime(), value };
  return value;
}

// Settings › Connections' test: does this key read the costs? { ok, detail }, as the other checks answer.
export async function checkOpenAICosts(key, { fetch = globalThis.fetch, now = new Date() } = {}) {
  try {
    await page(key, { start_time: Math.floor(now.getTime() / 1000) - 86_400, limit: 1 }, fetch);
    return { ok: true, detail: "The key reads the organization's costs." };
  } catch (e) {
    if (e.openaiStatus === 401) return { ok: false, detail: "OpenAI refused the key: check that it is complete and not revoked." };
    if (e.openaiStatus === 403) return { ok: false, detail: "This key cannot read the costs: it takes an Admin key (sk-admin-…) from the organization's settings." };
    if (e.openaiStatus) return { ok: false, detail: e.message };
    return { ok: false, detail: `OpenAI did not answer: ${e.message}` };
  }
}

// For the tests: the next read asks OpenAI again.
export function forgetOpenAICosts() {
  cache = null;
}
