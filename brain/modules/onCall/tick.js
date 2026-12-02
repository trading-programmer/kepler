// brain/modules/onCall/tick.js — one tick of the watchdog (every 5 minutes, driven by the plugin's task): finished
// rounds judged, held alerts delivered, then — when no round runs — the survey if the plan is empty or old, the
// watcher's pass (in the background: the tick does not wait for it), and a round when something calls for one.

import { getSessionRun, readLatestRunEvent, getMeta as keplerMeta } from "../../../core/db.js";
import { timezone } from "../../../core/identity.js";
import { isPluginActive } from "../../../core/plugins.js";
import { fastModel } from "../../../core/llm.js";
import { openCards } from "../../../assistant/deck.js";
import { agentQuota, planFull, backgroundAgent } from "../../../assistant/agents/quota.js";
import { modelChoice } from "../../../core/providers.js";
import { getMeta, setMeta, readSignals, getSignal, updateSignal, readOpenEvents, markEvents, readRounds, getRound, updateRound, activeIgnores, pruneOld } from "./store.js";
import { watch } from "./watcher.js";
import { openSession, readingToolsOnThisMachine } from "./mcp.js";
import { surveyPrompt, roundPrompt, parseVerdict, worthAlert, applyPlan, startRound, planForPrompt } from "./rounds.js";
import { deliver, showCard, keepAnswers } from "./alert.js";

// The plugin's settings (plugins/watchdog/plugin.json) as the tick uses them. morningAt "" means no morning round.
export function settings(o = {}) {
  const morningAt = String(o.morningAt ?? "07:00").trim();
  if (morningAt && !/^([01]\d|2[0-3]):[0-5]\d$/.test(morningAt)) throw new Error(`watchdog: "Morning round at" must look like 07:00, or be empty (is "${morningAt}")`);
  return {
    watchEveryMs: (o.watchEveryMinutes ?? 10) * 60_000, morningAt, afterChangeMs: (o.afterChangeMinutes ?? 60) * 60_000,
    cooldownMs: (o.cooldownMinutes ?? 120) * 60_000, changeGapMs: (o.changeGapMinutes ?? 60) * 60_000,
    runBudgetUsd: o.runBudgetUsd ?? 1, dailyBudgetUsd: o.dailyBudgetUsd ?? 2, dailyRequests: o.dailyRequests ?? 10, model: o.model || fastModel(),
    resurveyMs: (o.resurveyDays ?? 7) * 86_400_000, brief: String(o.brief ?? "").trim(),
  };
}

const localDay = (ms) => new Date(ms).toLocaleDateString("sv-SE", { timeZone: timezone() });
const localTime = (ms) => new Date(ms).toLocaleTimeString("sv-SE", { timeZone: timezone(), hour: "2-digit", minute: "2-digit" });
const midnight = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.toISOString(); };

// A round's run cost — dollars on Claude, premium requests on Copilot —, cached once its round moved on (it is final
// then): a run's row holds its whole input before its cost, too much to read again on every tick.
const runSpends = new Map();
function spendOf(r) {
  if (!r.runId) return null;
  if (runSpends.has(r.runId)) return runSpends.get(r.runId);
  const run = getSessionRun(r.runId);
  const spend = { usd: run?.costUsd ?? null, requests: run?.requests ?? null };
  if (r.state !== "running") runSpends.set(r.runId, spend);
  return spend;
}
export const runCost = (r) => spendOf(r)?.usd ?? null;
export const runRequests = (r) => spendOf(r)?.requests ?? null;
// What today's rounds and surveys cost: no round starts once it reaches the daily budget in the unit the rounds' model
// is paid in; the watching goes on.
const roundsToday = (now) => readRounds({ since: midnight(now), limit: 1000 });
export const spentToday = (now) => roundsToday(now).reduce((sum, r) => sum + (runCost(r) ?? 0), 0);
export const requestsToday = (now) => roundsToday(now).reduce((sum, r) => sum + (runRequests(r) ?? 0), 0);

// A round that judged nothing leaves its trigger standing: its changes open again, the morning due again.
const release = (round) => { markEvents(round.trigger.events ?? [], null); if (round.trigger.morning) setMeta("morningDay", null); };

// A finished round: its plan changes (each proven), then an alert when it is worth one, else quiet — and an outlier that
// led to nothing needs a little more to speak up next time.
export async function followRounds({ sessionFactory = openSession } = {}) {
  for (const round of readRounds({ state: "running", limit: 5 })) {
    const run = round.runId ? getSessionRun(round.runId) : null;
    if (run && !["done", "failed", "cancelled"].includes(run.status)) continue;
    const verdict = run?.status === "done" ? parseVerdict(readLatestRunEvent(round.runId, "result")?.summary) : null;
    // When its run ended (its last write), not when a tick found it — the machine may have slept in between. A round
    // without its run ends now.
    const finishedAt = run ? run.updatedAt : new Date().toISOString();
    // No verdict — its run failed or ended without the json: it judged nothing either, so its changes are not lost to
    // it; a round takes them again after a while.
    if (!verdict) {
      updateRound(round.id, { state: "failed", finishedAt });
      release(round);
      console.log(`[watchdog] ${round.kind} round ${round.id}: no verdict (run ${run?.status ?? "missing"}) — again later`);
      continue;
    }
    // Its session lacked a server, or it could not reach what it needed and found nothing: no verdict on the environment
    // and no plan change — the trigger stands, and a round takes it again once the sources answer. Only a round that could
    // judge nothing: one that missed a source but judged with confidence keeps its verdict and plan.
    const down = round.runId ? readLatestRunEvent(round.runId, "mcp_down")?.data?.servers ?? [] : [];
    if (down.length || (!verdict.alert && verdict.unreached.length && verdict.confidence === "low")) {
      updateRound(round.id, { verdictJson: JSON.stringify({ ...verdict, unreached: [...down.map((s) => `MCP server ${s} did not start`), ...verdict.unreached] }), state: "unreached", finishedAt });
      release(round);
      console.log(`[watchdog] ${round.kind} round ${round.id}: sources unreached (${[...down, ...verdict.unreached].join("; ").slice(0, 300)}) — again later`);
      continue;
    }
    let planDone = [];
    if (verdict.plan.add.length + verdict.plan.fix.length + verdict.plan.retire.length) {
      const session = sessionFactory();
      try { planDone = await applyPlan(verdict.plan, round.id, { session }); } finally { await session.close(); }
    }
    const alert = worthAlert(verdict);
    updateRound(round.id, { verdictJson: JSON.stringify({ ...verdict, planDone }), state: alert ? "held" : "quiet", finishedAt });
    if (!alert) for (const o of round.trigger.outliers ?? []) { const s = getSignal(o.signal); if (s) updateSignal(s.id, { factor: Math.min(10, s.factor * 1.2) }); }
    if (alert) await deliver(getRound(round.id));
    console.log(`[watchdog] ${round.kind} round ${round.id}: ${verdict.alert ? `${verdict.confidence} — ${verdict.title}` : "nothing"}${planDone.length ? `; plan: ${planDone.join(", ")}` : ""}`);
  }
}

// What calls for a round now: the morning's, changes settled for a while that no round saw, outliers of the last pass
// (not again within a cooldown of a round on the same signal). null when nothing does. Changes wait changeGapMs after
// the last change round and go together (a morning of deployments would call one round per change); an outlier round
// takes them along.
export function dueTrigger(set, { now, outliers = [] }) {
  const trigger = {};
  if (set.morningAt && getMeta("morningDay") !== localDay(now) && localTime(now) >= set.morningAt) trigger.morning = true;
  const cooling = new Set(readRounds({ since: new Date(now - set.cooldownMs).toISOString() }).flatMap((r) => (r.trigger.outliers ?? []).map((o) => o.signal)));
  const standing = outliers.filter((o) => !cooling.has(o.signal));
  if (standing.length) trigger.outliers = standing;
  const events = readOpenEvents(new Date(now - set.afterChangeMs).toISOString());
  const [lastChange] = readRounds({ kind: "change", limit: 1 });
  const gapOver = !lastChange || now - Date.parse(lastChange.createdAt) >= set.changeGapMs;
  if (events.length && (gapOver || standing.length)) trigger.events = events;
  trigger.kind = trigger.outliers ? "outlier" : trigger.events ? "change" : trigger.morning ? "morning" : null;
  return trigger.kind ? trigger : null;
}

let watching = null; // the watcher's pass under way
let seen = null;     // its outliers, for the next tick
export const passUnderway = () => !!watching;

// Whether the environment answered lately: the last pass reached most of its sources over the network (one that did not
// is the machine being offline). A round or a survey then would only pay for nothing.
export const REACHABLE_FOR_MS = 60 * 60_000;
export const reachable = (now) => { const at = getMeta("reachedAt"); return !!at && now - Date.parse(at) < REACHABLE_FOR_MS && getMeta("offline") !== true; };

// A survey when none ever finished (a failed one is tried again after half an hour, not every tick), when the owner
// asked for one or changed the brief since the last, when the plan is empty a day after the last, and every resurveyDays.
export const RETRY_SURVEY_MS = 30 * 60_000;
export const RETRY_ROUND_MS = 30 * 60_000;
export const surveyDue = (plan, now, set) => {
  const surveys = readRounds({ kind: "survey", limit: 20 });
  if (surveys[0] && now - Date.parse(surveys[0].createdAt) < RETRY_SURVEY_MS) return false;
  const done = surveys.find((r) => !["running", "failed"].includes(r.state));
  if (!done || getMeta("surveyRequested") === true || (getMeta("surveyBrief") ?? "") !== set.brief) return true;
  const age = now - Date.parse(done.createdAt);
  return (!plan.length && age > 86_400_000) || age > set.resurveyMs;
};

// The feeds Kepler keeps that a signal can read: the GitHub plugin's workflow runs while it is active.
const activeFeeds = () => (isPluginActive("github") ? ["github_runs"] : []);

export async function tick(o, { now = Date.now(), sessionFactory = openSession, start = startRound, readingTools = readingToolsOnThisMachine, feeds = activeFeeds, background = true, quota = (agent) => agentQuota(agent, { now }) } = {}) {
  const set = settings(o);
  if (getMeta("prunedDay") !== localDay(now)) { pruneOld(now); setMeta("prunedDay", localDay(now)); }
  await keepAnswers(now); // answers whose fact could not be stored (the embedding service down) — again until it holds
  await followRounds({ sessionFactory });
  for (const r of readRounds({ state: "held", limit: 5 })) await deliver(r);
  // An alert not answered yet keeps its card (cards live in memory: shown again after a restart, without a second
  // notification) — every one of them.
  for (const r of readRounds({ state: "alerted", unanswered: true, limit: 50 })) if (!openCards().some((c) => c.id === r.cardId)) showCard(r);
  // What holds back a new round or survey — a round running, one that could not reach its sources or failed (taken again
  // after a while, not on every tick), the watchdog's own budget for today spent, Kepler's background budget nearly
  // spent (both kept for the station). Never the watcher's pass: it costs nothing.
  // On one of Copilot's models the budget is premium requests and the plan Copilot's; else dollars and background work's.
  const onCopilot = modelChoice(set.model).provider === "copilot";
  const spent = spentToday(now), used = onCopilot ? requestsToday(now) : 0;
  const budget = onCopilot ? { unit: "requests", usedRequests: used, limitRequests: set.dailyRequests, spent: used >= set.dailyRequests }
    : { spentUsd: spent, limitUsd: set.dailyBudgetUsd, spent: spent >= set.dailyBudgetUsd };
  setMeta("budget", budget);
  const full = planFull(quota(onCopilot ? "copilot" : backgroundAgent()));
  setMeta("planFull", full);
  const [last] = readRounds({ limit: 1 });
  const held = readRounds({ state: "running", limit: 1 }).length ? "round-running"
    : ["unreached", "failed"].includes(last?.state) && now - Date.parse(last.finishedAt ?? last.createdAt) < RETRY_ROUND_MS
      ? (last.state === "failed" ? "waiting-after-failure" : "waiting-for-sources")
      : budget.spent ? "budget-spent" : full ? "plan-full" : null;
  // A round never spends more than the day has left (a Copilot run takes no dollar cap: it is paid per prompt).
  const runBudgetUsd = onCopilot ? null : Math.min(set.runBudgetUsd, set.dailyBudgetUsd - spent);

  const plan = planForPrompt();
  // What the worker cannot reach: the watcher's pass (a survey the last one, a round the one it follows), and Kepler's
  // own work network check (background.js keeps it in kv_meta). Unknown (no check yet) claims nothing.
  const unreachedNow = () => Object.keys(getMeta("lastPass")?.missedBy ?? {});
  const offWork = JSON.parse(keplerMeta("workNetwork") ?? "null")?.up === false;
  // The first survey has nothing to judge reachability by, nor does one with no signals (a pass over none reaches
  // nothing, so it would wait forever); every other start waits for an environment that answers.
  const surveys = readRounds({ kind: "survey", limit: 20 });
  const firstSurvey = !surveys.some((r) => !["running", "failed"].includes(r.state));
  if (!held && surveyDue(plan, now, set) && (firstSurvey || !plan.length || reachable(now))) {
    const session = sessionFactory();
    let tools;
    try { tools = await readingTools(session); } finally { await session.close(); }
    const lastSurvey = surveys.find((r) => r.verdict?.planDone)?.verdict.planDone ?? [];
    await start("survey", { survey: true }, { prompt: surveyPrompt({ tools, feeds: feeds(), signals: plan, brief: set.brief, unreached: unreachedNow(), offWork, lastSurvey }), runBudgetUsd, model: set.model });
    setMeta("surveyBrief", set.brief);
    setMeta("surveyRequested", false);
    return { outcome: "survey-started" };
  }

  const lastWatch = getMeta("watchAt");
  if (!watching && (!lastWatch || now - Date.parse(lastWatch) >= set.watchEveryMs)) {
    setMeta("watchAt", new Date(now).toISOString());
    const session = sessionFactory();
    watching = watch({ session, now })
      .then((r) => {
        seen = r;
        // What the pass found, for the station (overview.js): the next tick takes the outliers, this keeps them.
        setMeta("lastPass", { at: new Date(now).toISOString(), doneAt: new Date().toISOString(), reached: r.reached, missed: r.missed, missedBy: r.missedBy, outliers: r.outliers, errors: r.errors, events: r.events.length });
        // More sources answered than could not be reached: the environment is there, and what did not answer is named
        // (missedBy). A public source or two answering while the rest cannot is the machine being offline.
        if (r.reached > r.missed) { setMeta("reachedAt", new Date(now).toISOString()); setMeta("offline", false); } else if (r.missed) setMeta("offline", true);
        if (r.errors.length) console.warn(`[watchdog] signals failing: ${r.errors.map((e) => `#${e.signal} ${e.error}`).join("; ")}`);
      })
      .catch((e) => console.warn(`[watchdog] watcher: ${e.message}`))
      .finally(() => session.close().finally(() => { watching = null; }));
    if (!background) await watching;
  }
  if (held) return { outcome: held };
  if (!reachable(now)) return { outcome: watching ? "watching" : "offline" };
  const outliers = seen?.outliers ?? [];
  seen = null;
  const trigger = dueTrigger(set, { now, outliers });
  if (!trigger) return { outcome: watching ? "watching" : "no-signal" };
  const earlier = readRounds({ since: midnight(now) }).reverse();
  const id = await start(trigger.kind, trigger, { prompt: roundPrompt(trigger, { now: new Date(now), earlier, signals: plan, brief: set.brief, ignores: activeIgnores(now), unreached: unreachedNow(), offWork }), runBudgetUsd, model: set.model });
  if (trigger.events) markEvents(trigger.events, id);
  if (trigger.morning) setMeta("morningDay", localDay(now));
  return { outcome: "round-started" };
}
