// assistant/claudeReserve.js — the daily budget for background work on Claude. Kepler pays for Claude per token (an
// Anthropic API key), so work nobody is waiting for right now — background tasks, the brain, the runs Kepler starts —
// stops for the rest of the local day once it has spent `budget.dailyUsd` (default 3). What the owner starts (a chat
// turn, a button, a hosted session) is never held and does not count against it.
//
// Spend is the SDK result's total_cost_usd, added per call (core/usage.js recordUsage → noteSpend). The day's total is
// kept in meta, so a restart knows it. Besides the budget, a refusal from the API pauses background work for a while:
// a rate limit (HTTP 429) for a few minutes, a billing error (the account's credit used up) for half an hour.
//
// The gate: holdForReserve() at the ways to Claude (core/llm.js dispatchChat, brain/llm.js callBrainLlm,
// assistant/runs.js startRun) throws a ClaudeReserved for a background caller; forOwner(fn) marks what the owner started
// and whatever it calls on its way (a tool of their turn). The names say "reserve" for the callers' sake: a hold is the
// budget spent or the API's pause.
//
// With background work on GitHub Copilot (llm.backgroundProvider, core/providers.js) the hold is Copilot's instead:
// Copilot bills premium requests per prompt (times the model's multiplier) and reports no dollars, so the day's cap is
// `copilot.dailyRequests`. claudeReserve() answers for whichever provider background work is on, so every gate and
// every "is background work held?" check stays as it is.
import { AsyncLocalStorage } from "node:async_hooks";
import { getMeta, setMeta, insertAudit } from "../core/db.js";
import { getConfig } from "../core/config.js";
import { timezone, locale } from "../core/identity.js";
import { backgroundProvider, modelChoice } from "../core/providers.js";

const SPEND_KEY = "budget:spend";  // { day, usd }: background spend of the local day
const PAUSE_KEY = "budget:pause";  // { kind, reset, since, cause } | null: the API's refusal
const REQUESTS_KEY = "budget:copilotRequests"; // { day, requests, reachedAt }: background premium requests of the local day
const PAUSE_MS = { "rate-limit": 5 * 60_000, billing: 30 * 60_000 };
export const DEFAULT_DAILY_USD = 3;
export const DEFAULT_DAILY_REQUESTS = 50;

export function dailyBudgetUsd(cfg = getConfig()) {
  const v = cfg.budget?.dailyUsd ?? DEFAULT_DAILY_USD;
  if (!(typeof v === "number" && v >= 0)) throw new Error(`budget.dailyUsd must be a number of US dollars ≥ 0, not ${JSON.stringify(v)}`);
  return v;
}

export function dailyBudgetRequests(cfg = getConfig()) {
  const v = cfg.copilot?.dailyRequests ?? DEFAULT_DAILY_REQUESTS;
  if (!(Number.isInteger(v) && v >= 0)) throw new Error(`copilot.dailyRequests must be a whole number of premium requests ≥ 0, not ${JSON.stringify(v)}`);
  return v;
}

const readMeta = (key) => { try { return JSON.parse(getMeta(key) ?? "null"); } catch { return null; } };
let spend = readMeta(SPEND_KEY);
let pause = readMeta(PAUSE_KEY);
let requests = readMeta(REQUESTS_KEY);

// The local day ("YYYY-MM-DD") in the owner's timezone, and the next local midnight after `now`.
function localParts(now) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone(), year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(now)).map((p) => [p.type, p.value]));
  return parts;
}
export function localDay(now = Date.now()) {
  const p = localParts(now);
  return `${p.year}-${p.month}-${p.day}`;
}
function nextLocalMidnight(now) {
  const p = localParts(now);
  const into = ((Number(p.hour) * 60 + Number(p.minute)) * 60 + Number(p.second)) * 1000 + new Date(now).getMilliseconds();
  return new Date(now - into + 86_400_000).toISOString(); // a DST day is off by its hour: only shown, the day decides
}

// What background work has spent on Claude today, in US dollars.
export function spentToday(now = Date.now()) {
  return spend?.day === localDay(now) ? spend.usd : 0;
}

// The premium requests background work has used on Copilot today.
export function requestsToday(now = Date.now()) {
  return requests?.day === localDay(now) ? requests.requests : 0;
}

export class ClaudeReserved extends Error {
  constructor(r, what) {
    super(`${r.kind === "requests" ? "Copilot" : "Claude"} is held (${reserveLine(r)}): ${what ?? "background work"} waits`);
    this.code = "CLAUDE_RESERVE";
    this.reserve = r;
  }
}
export const isReserved = (e) => e?.code === "CLAUDE_RESERVE";

const hm = (iso) => new Date(iso).toLocaleTimeString(locale(), { timeZone: timezone(), hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const usd = (n) => `$${Number(n).toFixed(2)}`;
export function reserveLine(r) {
  const until = r.reset ? ` until ${hm(r.reset)}` : "";
  if (r.kind === "requests") return `today's background budget of ${r.limitRequests} Copilot premium requests is used (${+r.usedRequests.toFixed(2)})${until}`;
  if (r.kind === "budget") return `today's background budget of ${usd(r.limitUsd)} is spent (${usd(r.spentUsd)})${until}`;
  if (r.kind === "billing") return `the API account is out of credit${until}`;
  return `the API's rate limit${until}`;
}

// The hold as it stands now: null when background work may call its model, else { kind: "budget" | "rate-limit" |
// "billing" | "requests", reset, since, cause, spentUsd?, limitUsd?, usedRequests?, limitRequests? }. A caller that runs
// on a provider of its own (a plugin's model set to Copilot) names it.
export function claudeReserve(now = Date.now(), provider = backgroundProvider()) {
  if (provider === "copilot") return copilotHold(now);
  if (pause && Date.parse(pause.reset) <= now) endPause("its time passed", now);
  if (pause) return pause;
  const limitUsd = dailyBudgetUsd(), spentUsd = spentToday(now);
  if (spentUsd < limitUsd) return null;
  return { kind: "budget", spentUsd, limitUsd, reset: nextLocalMidnight(now), since: spend?.reachedAt ?? null, cause: "daily budget" };
}

// The hold for a caller whose model a setting names: Copilot's day for one of Copilot's own models ("copilot:<id>"),
// else background work's — a Claude model runs where background work runs.
export const reserveFor = (model, now = Date.now()) => claudeReserve(now, modelChoice(model).provider === "copilot" ? "copilot" : undefined);

// A background call's cost (USD) adds to the day's spend; crossing the budget is said once.
export function noteSpend(costUsd, now = Date.now()) {
  if (!(costUsd > 0)) return;
  const day = localDay(now);
  const before = spend?.day === day ? spend.usd : 0;
  spend = { day, usd: before + costUsd, reachedAt: spend?.day === day ? spend.reachedAt ?? null : null };
  const limit = dailyBudgetUsd();
  if (before < limit && spend.usd >= limit) {
    spend.reachedAt = new Date(now).toISOString();
    console.log(`[budget] background work spent ${usd(spend.usd)} of today's ${usd(limit)}: it waits until tomorrow`);
    try { insertAudit({ action: "claude-budget-spent", sender: "budget", day, spentUsd: spend.usd, limitUsd: limit }); } catch { /* the db down: the line above says it */ }
  }
  setMeta(SPEND_KEY, JSON.stringify(spend));
}

function copilotHold(now) {
  const limitRequests = dailyBudgetRequests(), usedRequests = requestsToday(now);
  if (usedRequests < limitRequests) return null;
  return { kind: "requests", usedRequests, limitRequests, reset: nextLocalMidnight(now), since: requests?.reachedAt ?? null, cause: "daily budget" };
}

// A background call's premium requests add to the day's count; crossing the cap is said once.
export function noteRequests(n, now = Date.now()) {
  if (!(n > 0)) return;
  const day = localDay(now);
  const before = requests?.day === day ? requests.requests : 0;
  requests = { day, requests: before + n, reachedAt: requests?.day === day ? requests.reachedAt ?? null : null };
  const limit = dailyBudgetRequests();
  if (before < limit && requests.requests >= limit) {
    requests.reachedAt = new Date(now).toISOString();
    console.log(`[budget] background work used ${+requests.requests.toFixed(2)} of today's ${limit} Copilot premium requests: it waits until tomorrow`);
    try { insertAudit({ action: "copilot-budget-spent", sender: "budget", day, requests: requests.requests, limit }); } catch { /* the db down: the line above says it */ }
  }
  setMeta(REQUESTS_KEY, JSON.stringify(requests));
}

function endPause(why, now = Date.now()) {
  if (!pause) return;
  console.log(`[budget] pause over — ${why}: background work on Claude goes on`);
  try { insertAudit({ action: "claude-pause-off", sender: "budget", why, since: pause.since, until: new Date(now).toISOString() }); } catch { /* as above */ }
  pause = null;
  setMeta(PAUSE_KEY, "null");
}

// A refusal from the API in an SDK message → { kind, reset } | null: an assistant message the CLI ended on a rate limit
// or a billing error, a rejected rate-limit event (with its reset), or an error result in the API's words.
const RATE_TEXT = /\b429\b|rate[_ ]limit/i;
const BILLING_TEXT = /credit balance is too low|billing[_ ]error/i;
const epoch = (n) => (n ? new Date(n < 1e12 ? n * 1000 : n).toISOString() : null);
const fromText = (text) => (BILLING_TEXT.test(text) ? { kind: "billing", reset: null } : RATE_TEXT.test(text) ? { kind: "rate-limit", reset: null } : null);
export function refusalOf(msg) {
  if (msg?.type === "assistant" && msg.error === "rate_limit") return { kind: "rate-limit", reset: null };
  if (msg?.type === "assistant" && msg.error === "billing_error") return { kind: "billing", reset: null };
  if (msg?.type === "rate_limit_event" && msg.rate_limit_info?.status === "rejected") return { kind: "rate-limit", reset: epoch(msg.rate_limit_info.resetsAt) };
  if (msg?.type === "result" && msg.is_error) return fromText(String(msg.result ?? msg.errors?.join("; ") ?? ""));
  return null;
}
// The SDK's error when a turn ended on such a refusal (it throws the result's text).
export function refusalOfError(e) {
  return fromText(String(e?.message ?? ""));
}
// The API refused: background work pauses from now (until the reset it named, else for the kind's while).
export function noteRefusal(r, caller, now = Date.now()) {
  const reset = r.reset ?? new Date(now + (PAUSE_MS[r.kind] ?? PAUSE_MS["rate-limit"])).toISOString();
  const was = pause;
  pause = { kind: r.kind ?? "rate-limit", reset: was && Date.parse(was.reset) > Date.parse(reset) ? was.reset : reset,
    since: was?.since ?? new Date(now).toISOString(), cause: `refused (${caller ?? "a call"})` };
  setMeta(PAUSE_KEY, JSON.stringify(pause));
  if (!was) {
    console.log(`[budget] pause — ${reserveLine(pause)} (${pause.cause}): background work on Claude waits`);
    try { insertAudit({ action: "claude-pause-on", sender: "budget", ...pause }); } catch { /* as above */ }
  }
}

// ── the gate ──
const owner = new AsyncLocalStorage();
export const forOwner = (fn) => owner.run(true, fn);
export const byOwner = () => owner.getStore() === true;
export function holdForReserve(what, { interactive = false, provider } = {}) {
  if (interactive || byOwner()) return;
  const r = claudeReserve(Date.now(), provider);
  if (r) throw new ClaudeReserved(r, what);
}

// The day's budget as an agent quota (assistant/agents/quota.js: the deck, the orbit and the phone show it).
export function budgetQuota(now = Date.now()) {
  const limitUsd = dailyBudgetUsd(), spentUsd = spentToday(now);
  return {
    period: "day", unit: "usd", unlimited: false, used: Math.round(spentUsd * 100) / 100, entitlement: limitUsd,
    remaining: Math.max(0, Math.round((limitUsd - spentUsd) * 100) / 100),
    percentUsed: limitUsd > 0 ? Math.round(Math.min(100, (spentUsd / limitUsd) * 100) * 10) / 10 : 100,
    reset: nextLocalMidnight(now), readAt: new Date(now).toISOString(),
  };
}

// Deprecated: the plan read this judged is gone; the hold is computed from the spend. Kept until background.js drops
// its claude-reserve task.
export const judgeQuota = (_q, now = Date.now()) => claudeReserve(now);

// Tests only: no spend, no pause, no requests.
export function resetReserveForTests() {
  spend = null; pause = null; requests = null;
  setMeta(SPEND_KEY, "null"); setMeta(PAUSE_KEY, "null"); setMeta(REQUESTS_KEY, "null");
}
