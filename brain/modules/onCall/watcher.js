// brain/modules/onCall/watcher.js — the watcher: it reads every active signal of the plan, keeps each health value
// in the signal's own history and records new change events. One rule for every signal, whatever it measures: a
// value breaks with its own past.

import { readSignals, readHistory, addMeasurement, updateSignal, knownEventIds, addEvents } from "./store.js";
import { readSignal, sourceKey } from "./signals.js";
import { scrubSecrets } from "../../../core/scrub.js";

const WEEK_MS = 7 * 86_400_000;
export const MIN_HISTORY = 6;   // earlier readings a value is judged against (an hour at the default cadence)
export const BROKEN_AFTER = 9;         // failed readings in a row before a signal counts as broken (a round may fix it): 1.5 h
// A failure that says the source could not be reached (the VPN is down, the machine is offline) is no fault of the
// signal: it never counts towards broken.
export const unreachable = (message) => /fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|socket hang up|getaddrinfo|timed out|timeout|not reachable|unreachable|aborted/i.test(String(message ?? ""));

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// A health signal's usual level and from where on a value breaks with it: a count factor times its usual level, and
// any at all when it is usually none; a failure (0 or 1) whenever it is usually 0; any other number factor times the
// usual level. null while the history is too short to tell. The factor is the signal's own, learned from the owner's
// answers and quiet rounds, and counts in full; a usually-empty count speaking up at 1 is what finds real problems.
export function level(history, { measure, factor = 3 }) {
  if (history.length < MIN_HISTORY) return null;
  const usual = median(history);
  let threshold;
  if (measure.failed) threshold = usual < 0.5 ? 1 : Infinity;
  else if ("count" in measure) threshold = Math.max(1, Math.ceil(factor * usual));
  else threshold = usual > 0 ? factor * usual : Infinity;
  return { usual, threshold };
}

// A count that reads its own limit cannot rise: the answer was cut there. Such a reading is a fault of the signal, for a
// round to fix, not a value.
export const saturated = (spec, value) => "count" in (spec.measure ?? {}) && Number.isFinite(Number(spec.source?.args?.limit))
  && value >= Number(spec.source.args.limit);

// Whether a health value breaks with its own history (level); null when nothing stands out or it cannot tell yet.
export function outlier(value, history, opts) {
  const l = level(history, opts);
  return l && value >= l.threshold ? l : null;
}

// One pass over the plan: { outliers: [{ signal, name, scope, value, usual, threshold }], events, errors, reached, missed,
// missedBy } — reached / missed: the readings over the network that answered / could not reach their source; missedBy:
// per source (an MCP server, a plugin tool, an http host) the readings that could not reach it.
export async function watch({ session, now = Date.now() }) {
  const stamp = new Date(now).toISOString();
  const outliers = [], events = [], errors = [];
  let reached = 0, missed = 0;
  const missedBy = {};
  const signals = readSignals({ state: "active" });
  for (const s of signals) {
    try {
      const r = await readSignal(s, { session });
      if (s.kind === "health") {
        if (saturated(s.spec, r.value)) throw new Error(`saturated: the reading is at its limit of ${s.spec.source.args.limit}, so it cannot rise — count fewer rows or summarize`);
        const history = readHistory(s.id, new Date(now - WEEK_MS).toISOString());
        addMeasurement(s.id, stamp, r.value);
        const o = outlier(r.value, history, { measure: s.spec.measure, factor: s.factor });
        if (o) outliers.push({ signal: s.id, name: s.name, scope: s.scope, value: r.value, ...o });
      } else {
        const known = knownEventIds(s.id);
        const found = r.events.filter((e) => !known.has(String(e.id)));
        // A change signal's first reading is what happened before it watched: known, but no round's business.
        addEvents(s.id, found, stamp, known.size ? null : 0);
        if (known.size) events.push(...found.map((e) => ({ signal: s.id, name: s.name, ...e })));
      }
      if (s.spec.source.type !== "feed") reached++;
      if (s.failures) updateSignal(s.id, { failures: 0, lastError: null });
    } catch (e) {
      if (unreachable(e.message)) {
        missed++;
        const by = sourceKey(s.spec.source);
        missedBy[by] = (missedBy[by] ?? 0) + 1;
        continue;
      }
      // A server's error may name the URL it called, a key with it.
      const failures = s.failures + 1, message = scrubSecrets(String(e.message));
      updateSignal(s.id, { failures, lastError: message.slice(0, 300), ...(failures >= BROKEN_AFTER ? { state: "broken" } : {}) });
      errors.push({ signal: s.id, name: s.name, error: message.slice(0, 200) });
    }
  }
  return { outliers, events, errors, reached, missed, missedBy };
}
