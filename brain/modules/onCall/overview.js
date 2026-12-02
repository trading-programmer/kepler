// brain/modules/onCall/overview.js — what the watchdog is at, for its station in the orbit (index.js overview,
// api/brain.js): whether it sees the environment, its rounds with their verdicts and the owner's answers, every signal
// with its readings against its usual level, and the changes it found — a watchdog gone blind must not go unseen.

import { getMeta, readSignals, readSeries, readRounds, readRecentEvents, activeIgnores, onCallRoundsVersion, onCallMeasurementsVersion } from "./store.js";
import { settings, reachable, passUnderway, runCost, runRequests, REACHABLE_FOR_MS } from "./tick.js";
import { level } from "./watcher.js";
import { sourceKey } from "./signals.js";

const DAY_MS = 86_400_000;
const SERIES_POINTS = 48;  // a day of readings at the default cadence
const ROUNDS_SHOWN = 30;
const RETIRED_SHOWN = 20;
const TRIGGER_EVENTS_SHOWN = 8; // a round on a busy day takes 25 changes
const EVENTS_SINCE_MS = 2 * DAY_MS;

const iso = (ms) => new Date(ms).toISOString();
const midnight = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const finite = (n) => (Number.isFinite(n) ? n : null);

// Where a signal reads from, in a few words.
const sourceOf = ({ source }) => (source.type === "mcp" ? `${source.server} · ${source.tool}` : source.type === "plugin" ? `plugin · ${source.tool}` : sourceKey(source));

function roundView(r) {
  const t = r.trigger;
  return {
    id: r.id, kind: r.kind, state: r.state, createdAt: r.createdAt, finishedAt: r.finishedAt, alertedAt: r.alertedAt,
    answer: r.answer, reason: r.reason, answeredAt: r.answeredAt, costUsd: runCost(r), requests: runRequests(r),
    trigger: {
      morning: !!t.morning,
      events: (t.events ?? []).slice(0, TRIGGER_EVENTS_SHOWN).map((e) => ({ name: e.signalName, scope: e.scope, title: e.title, at: e.at })),
      eventCount: (t.events ?? []).length,
      outliers: (t.outliers ?? []).map((o) => ({ name: o.name, scope: o.scope, value: o.value, usual: o.usual, threshold: finite(o.threshold) })),
    },
    verdict: r.verdict && {
      alert: r.verdict.alert, confidence: r.verdict.confidence, scope: r.verdict.scope, title: r.verdict.title, message: r.verdict.message,
      kind: r.verdict.kind ?? "incident", check: r.verdict.check, evidence: r.verdict.evidence, unreached: r.verdict.unreached, gaps: r.verdict.gaps, planDone: r.verdict.planDone ?? [],
    },
  };
}

// A health signal's week of readings, read again only when a reading was written or the day turned (as the rounds,
// roundsOf): every signal's week on every poll is too much for a busy disk, and a pass of the watcher writes them only
// every few minutes. A signal new since then is read on its own.
let seriesCached = { key: null, bySignal: new Map() };
function seriesOf(signal, now) {
  const key = `${onCallMeasurementsVersion()}|${midnight(now)}`;
  if (seriesCached.key !== key) seriesCached = { key, bySignal: new Map() };
  let series = seriesCached.bySignal.get(signal);
  if (!series) seriesCached.bySignal.set(signal, series = readSeries(signal, iso(now - 7 * DAY_MS)));
  return series;
}

// A health signal: its last readings and where they stand against its usual level (the watcher's rule, with the history
// it had for the last one). A change signal: what it found lately.
function signalView(s, { now, events }) {
  const base = { id: s.id, name: s.name, kind: s.kind, scope: s.scope, state: s.state, why: s.why, factor: s.factor, failures: s.failures, lastError: s.lastError, source: sourceOf(s.spec) };
  if (s.kind === "change") {
    const mine = events.filter((e) => e.signal === s.id);
    return { ...base, events: mine.length, lastEvent: mine[0] ? { at: mine[0].at, title: mine[0].title } : null };
  }
  const series = seriesOf(s.id, now);
  const last = series.at(-1) ?? null;
  const l = last ? level(series.slice(0, -1).map((p) => p.value), { measure: s.spec.measure, factor: s.factor }) : null;
  return {
    ...base, last, usual: l?.usual ?? null, threshold: finite(l?.threshold), out: !!l && last.value >= l.threshold,
    series: series.slice(-SERIES_POINTS),
  };
}

// The week's rounds and what they cost: dollars on Claude, premium requests on Copilot.
function weekOf(now) {
  const rounds = readRounds({ since: iso(now - 7 * 86_400_000), limit: 10_000 });
  return { rounds: rounds.length, costUsd: rounds.reduce((sum, r) => sum + (runCost(r) ?? 0), 0), requests: rounds.reduce((sum, r) => sum + (runRequests(r) ?? 0), 0) };
}

// The rounds' part — the running one, the alert waiting, today's count; for the station the last ones with their cost and
// the week — read again only when a round was written or the day turned: their trigger and verdict JSON are too much to
// read on every poll. A running round's cost shows once the round moves on.
let cached = { key: null };
function roundsOf(now, full) {
  const key = `${onCallRoundsVersion()}|${midnight(now)}`;
  if (cached.key !== key) {
    const [running] = readRounds({ state: "running", limit: 1 });
    const [alert] = readRounds({ state: "alerted", unanswered: true, limit: 1 });
    cached = { key, running, alert, today: readRounds({ since: iso(midnight(now)), limit: 100 }).length };
  }
  if (full && !cached.rounds) Object.assign(cached, { rounds: readRounds({ limit: ROUNDS_SHOWN }).map(roundView), week: weekOf(now) });
  return cached;
}

// brief: whether it sees the environment and an alert waiting for the owner (polled all along); else all of it (the
// station, while it shows).
export function overview(config, { brief = false, now = Date.now() } = {}) {
  const set = settings(config);
  const rounds = roundsOf(now, !brief);
  const { running, alert } = rounds;
  const head = {
    running: true,
    now: iso(now),
    settings: { watchEveryMs: set.watchEveryMs, morningAt: set.morningAt, dailyBudgetUsd: set.dailyBudgetUsd, reachableForMs: REACHABLE_FOR_MS },
    status: {
      reachable: reachable(now), offline: getMeta("offline") === true, reachedAt: getMeta("reachedAt"), watchAt: getMeta("watchAt"),
      passUnderway: passUnderway(), lastPass: getMeta("lastPass"), budget: getMeta("budget") ?? null, planFull: getMeta("planFull") ?? null,
      roundsToday: rounds.today,
      // None set up is not blindness: the station says so instead of "blind" (a pass over none reaches nothing).
      signals: readSignals().filter((s) => s.state !== "retired").length,
      round: running ? { id: running.id, kind: running.kind, createdAt: running.createdAt } : null,
      alert: alert ? { id: alert.id, title: alert.verdict?.title ?? "", scope: alert.verdict?.scope ?? null, notice: alert.verdict?.kind === "notice", alertedAt: alert.alertedAt } : null,
    },
  };
  if (brief) return head;
  const events = readRecentEvents(iso(now - EVENTS_SINCE_MS));
  return {
    ...head,
    rounds: rounds.rounds,
    // Every round of the week, not only the shown ones.
    week: rounds.week,
    signals: readSignals().filter((s) => s.state !== "retired").map((s) => signalView(s, { now, events })),
    // The latest retired ones, so the owner can bring one back.
    retired: readSignals({ state: "retired" }).slice(-RETIRED_SHOWN).reverse().map((s) => ({ id: s.id, name: s.name, scope: s.scope, why: s.why, source: sourceOf(s.spec) })),
    events: events.map((e) => ({ signal: e.signal, name: e.signalName, scope: e.scope, at: e.at, title: e.title, roundId: e.roundId })),
    ignores: activeIgnores(now).map((i) => ({ id: i.id, roundId: i.roundId, what: i.what, reason: i.reason, until: i.until, createdAt: i.createdAt })),
  };
}
