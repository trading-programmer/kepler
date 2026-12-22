// Flights: a price watch on Google Flights. The owner sets up searches in the station (ui/station.js) — a route, one-way
// or round trip, candidate dates, passengers, nonstop, carry-on, the times a day it runs. Each run prices every date pair
// through the source (lib/source.js: fli in a Python child process) and keeps it (lib/store.js); a best price well below
// the search's own history is told to the owner, once per new low of a deal (lib/plan.js cheapness, dealOver). A search ends on its own once
// its last outbound date has passed. It needs Python 3.10+ with fli: what is missing is an error that says how
// to fix it (lib/source.js), shown in the station, in Settings' Test connection and as a failed run's error.
import { SCHEMA, SCHEMA_FAILURES, createStore } from "./lib/store.js";
import { searchOf, combosOf, shapeOf, localAt, nextSlot, isDue, hasEnded, cheapness, dealOver, MIN_POINTS } from "./lib/plan.js";
import * as source from "./lib/source.js";

const PHRASES = {
  en: { cheap: "Flight deal: {from} to {to} for {price}, {below}% under its usual {median} ({when}, {airline})." },
  de: { cheap: "Flugangebot: {from} nach {to} für {price}, {below} % unter dem üblichen Preis von {median} ({when}, {airline})." },
};

// deps: the tests' stand-ins for the price source and the clock; Kepler passes none.
export default async function activate(ctx, deps = {}) {
  await ctx.migrate(1, SCHEMA);
  await ctx.migrate(2, SCHEMA_FAILURES);
  const db = await ctx.db();
  const store = createStore(db);
  const { phrase } = await ctx.import("core/i18n.js");
  const src = { fetchQuotes: deps.fetchQuotes ?? source.fetchQuotes, checkSource: deps.checkSource ?? source.checkSource };
  const clock = deps.now ?? (() => Date.now());
  const tz = () => ctx.identity.timezone();
  const today = () => localAt(clock(), tz()).date;
  const settings = () => ctx.settings();
  const python = () => source.interpreterOf(settings().python);
  const money = (price, currency) => new Intl.NumberFormat(ctx.identity.locale(), { style: "currency", currency, maximumFractionDigits: 0 }).format(price);
  const dayOf = (d) => new Intl.DateTimeFormat(ctx.identity.locale(), { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
  const changed = (data = {}) => ctx.orbit.broadcast("changed", data).catch(() => {});

  // The source's health as last seen: a check (Python, fli) or the last run's error. setup: Python or fli is missing.
  let health = { checkedAt: null, ok: null, detail: null, setup: false };
  const failing = (at, e) => ({ checkedAt: at, ok: false, detail: e.message, setup: e.setup === true });
  async function checkNow() {
    const at = new Date(clock()).toISOString();
    try {
      const c = await src.checkSource({ python: python() });
      health = { checkedAt: at, ok: true, detail: `${c.source} on Python ${c.python}`, setup: false };
    } catch (e) {
      health = failing(at, e);
    }
    return health;
  }

  // ── a run ──
  async function alertIfCheap(s, runId, best, failed) {
    const fresh = store.search(s.id);
    const prior = store.comparable(s.id, fresh.basisAt, best.currency, runId).filter((r) => r.id !== runId).map((r) => r.price);
    const c = cheapness({ price: best.price, prior, percent: fresh.alertPercent, alertedPrice: fresh.alertedPrice });
    if (!c.alert) {
      // Not from a run that missed a date others priced: the cheap one may be the missing one.
      const whole = failed <= store.fewestFailed(s.id, fresh.basisAt);
      if (fresh.alertedPrice !== null && whole && dealOver({ price: best.price, prior, percent: fresh.alertPercent })) store.setAlerted(s.id, null);
      return false;
    }
    const text = phrase(PHRASES, "cheap", {
      from: s.origin, to: s.destination, price: money(best.price, best.currency), below: c.below, median: money(c.median, best.currency),
      when: best.ret ? `${dayOf(best.out)} – ${dayOf(best.ret)}` : dayOf(best.out),
      airline: [...new Set([best.outbound?.airline, best.inbound?.airline].filter(Boolean))].join(" / "),
    });
    await ctx.notify({ text, severity: "high" });
    store.setAlerted(s.id, best.price);
    return true;
  }

  async function run(s) {
    const at = new Date(clock()).toISOString();
    const combos = combosOf(s, today());
    store.tried(s.id, at);
    let res;
    try {
      res = await src.fetchQuotes({ python: python(), search: s, combos, currency: settings().currency, country: settings().country });
      health = { checkedAt: at, ok: true, detail: health.ok && health.detail?.startsWith(res.source) ? health.detail : res.source, setup: false };
    } catch (e) {
      health = failing(at, e);
      store.failed(s.id, e.message, { asked: e.setup !== true });
      ctx.log.warn(`[flights] ${s.origin}-${s.destination}: ${e.message}`);
      return { error: e.message };
    }
    const answered = res.results.filter((r) => r.ok), failures = res.results.filter((r) => !r.ok);
    if (!answered.length) {
      const error = `no date pair could be priced: ${failures[0]?.error ?? "no answer"}`;
      store.failed(s.id, error, { asked: true });
      ctx.log.warn(`[flights] ${s.origin}-${s.destination}: ${error}`);
      return { error };
    }
    const best = answered.filter((r) => r.price !== null).reduce((b, r) => (!b || r.price < b.price ? r : b), null);
    const note = failures.length ? `${failures.length} of ${combos.length} date pairs failed: ${failures[0].error}` : null;
    const runId = store.record(s.id, {
      at, bestPrice: best?.price ?? null, currency: best?.currency ?? settings().currency, pairs: combos.length, failed: failures.length,
      ignored: res.ignored, source: res.source, error: note,
    }, res.results);
    let alerted = false;
    if (s.alert && best) {
      try { alerted = await alertIfCheap(s, runId, best, failures.length); } catch (e) { ctx.log.error(`[flights] the alert for ${s.origin}-${s.destination} failed: ${e.message}`); }
    }
    return { best: best?.price ?? null, alerted };
  }

  // Due searches one after another; "Run now" queues one for the next round, which starts at once when none runs.
  const asked = new Set();
  let running = null, busy = false;
  async function round() {
    if (busy) return;
    busy = true;
    try {
      for (const listed of store.searches()) {
        // Read again: an earlier run of this round may have taken minutes, and the owner may have edited or deleted it.
        const s = store.search(listed.id);
        if (!s || s.endedAt) continue;
        if (hasEnded(s, today()) || !combosOf(s, today()).length) {
          store.end(s.id, new Date(clock()).toISOString());
          asked.delete(s.id);
          changed({ ended: s.id });
          continue;
        }
        if (!asked.delete(s.id) && !isDue(s, clock(), tz())) continue;
        running = s.id;
        changed({ running: s.id });
        try { await run(s); } finally { running = null; }
        changed({ ran: s.id });
      }
    } finally {
      busy = false;
    }
  }
  const kick = () => { round().catch((e) => ctx.log.error(`[flights] round failed: ${e.message}`)); };
  ctx.task({ name: "watch", every: 60, delay: 30, run: round });

  // ── the UI's reads ──
  function summary(s) {
    const latest = store.latestRun(s.id);
    const quotes = latest ? store.quotes(latest.id) : [];
    const best = quotes.filter((q) => q.price !== null).reduce((b, q) => (!b || q.price < b.price ? q : b), null);
    return {
      ...s,
      pairs: combosOf(s, today()).length,
      next: s.paused || s.endedAt ? null : nextSlot(s.times, clock(), tz()),
      latest: latest && { at: latest.at, price: latest.bestPrice, currency: latest.currency, ignored: latest.ignored, source: latest.source, note: latest.error, best },
      previous: latest ? store.previousPriced(s.id, latest.id)?.bestPrice ?? null : null,
      running: running === s.id, queued: asked.has(s.id),
    };
  }
  const overview = () => ({ now: new Date(clock()).toISOString(), today: today(), timezone: tz(), minPoints: MIN_POINTS, searches: store.searches().map(summary) });
  // What the station's setup guide names: the versions needed and the interpreter Kepler starts, and whether it is the default.
  const requires = () => ({ python: source.MIN_PYTHON, fli: source.MIN_FLI, command: source.commandOf(python()), fromSetting: !!String(settings().python ?? "").trim() });
  const own = (id) => {
    const s = store.search(Number(id));
    if (!s) throw new Error("that search is gone");
    return s;
  };

  ctx.orbit.on("overview", () => ({ ...overview(), health, requires: requires(), settings: { currency: settings().currency, country: settings().country || null } }));
  ctx.orbit.on("detail", (d) => {
    const s = own(d?.id), latest = store.latestRun(s.id);
    // usual: the runs the latest price is held against, for the station's median and its count.
    const usual = new Set(latest ? store.comparable(s.id, s.basisAt, latest.currency, latest.id).map((r) => r.id) : []);
    return { search: summary(s), runs: store.runs(s.id).map((r) => ({ ...r, usual: usual.has(r.id) })), quotes: latest ? store.quotes(latest.id) : [] };
  });
  ctx.orbit.on("save", (d) => {
    const at = new Date(clock()).toISOString();
    const s = searchOf(d?.search, today());
    let id;
    if (d?.id) {
      const was = own(d.id);
      id = was.id;
      store.update(id, s, at, { reshaped: shapeOf(was) !== shapeOf(s) });
    } else {
      id = store.insert(s, at);
    }
    changed({ saved: id });
    kick();
    return { id };
  });
  ctx.orbit.on("pause", (d) => {
    const s = own(d?.id);
    store.setPaused(s.id, !!d.paused);
    changed({ paused: s.id });
    return { paused: !!d.paused };
  });
  ctx.orbit.on("delete", (d) => {
    const s = own(d?.id);
    store.remove(s.id);
    asked.delete(s.id);
    changed({ deleted: s.id });
    return { deleted: s.id };
  });
  ctx.orbit.on("run", (d) => {
    const s = own(d?.id);
    if (s.endedAt) throw new Error("this search has ended: its last outbound date has passed");
    asked.add(s.id);
    changed({ queued: s.id });
    kick();
    return { queued: s.id };
  });
  // Whether Python and fli are there, asked of the source itself: the station's Check Python and Settings' Test connection.
  ctx.orbit.on("check", () => checkNow());
  ctx.testConnection(async () => {
    const h = await checkNow();
    return { ok: h.ok, detail: h.detail };
  });
}
