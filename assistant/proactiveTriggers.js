// Proactive trigger funnel. Source modules (git scanner, Teams poller,
// Jenkins watcher) call requestProactiveCheck({source}) when something
// noteworthy lands. We coalesce all triggers within triggerDebounceMs into
// a single runProactiveCycle() so the LLM gets a holistic view instead of
// firing per-event.
//
// The scheduler-driven periodic floor and the morning kickoff are wired
// here too — they bypass the debouncer (so the floor doesn't get pushed
// out forever by trigger spam).

import { brainConfig } from "../core/settingsSchema.js";
import { getMeta, setMeta } from "../core/db.js";
import { evaluate as evaluateProactive } from "../brain/modules/proactiveCheck/index.js";
import { insertBrainRun } from "../brain/store.js";
import { isReserved } from "./claudeReserve.js";

let pendingSources = new Set();
let debounceTimer = null;
let runInFlight = false;

async function fire(triggerSource) {
  if (runInFlight) {
    // Coalesce: another run is already going. Drop this trigger — the
    // current run will see the new state when it pulls the DB.
    return;
  }
  runInFlight = true;
  const startedAt = new Date().toISOString();
  const started = Date.now();
  try {
    const proCfg = brainConfig("brainProactive");
    if (!proCfg.enabled) return;
    // Side-channel triggerSource through modCfg so the brain module's
    // dispatch step records it on the proactive_messages row.
    const modCfg = { ...proCfg, _triggerSource: triggerSource };
    const result = await evaluateProactive({ symbol: null, config: modCfg });

    insertBrainRun({
      module: "proactiveCheck",
      symbol: null,
      startedAt,
      finishedAt: new Date().toISOString(),
      outcome: result.outcome,
      stages: result.stages,
      tokensIn: result.tokensIn || 0,
      tokensOut: result.tokensOut || 0,
      cacheReadTokens: result.cacheReadTokens || 0,
      costUsd: result.costUsd || 0,
      durationMs: Date.now() - started,
    });

    if (result.outcome === "spoken") {
      console.log(`📡 [proactive] spoken (${triggerSource}): "${result.decision?.message?.slice(0, 80) ?? ""}"`);
    } else if (result.outcome === "silence") {
      console.log(`📡 [proactive] silence (${triggerSource})`);
    } else if (result.outcome === "no-signal") {
      // Most common quiet-hour outcome — don't log
    } else if (result.outcome !== "parse-error") {
      // skipped-concurrent-run: the brain cycle's own check was running — nothing went wrong
      console.log(`[proactive] cycle outcome: ${result.outcome}`);
    }
  } catch (e) {
    // Claude held for the background is a wait, not a failure (the scheduler's own runs record it the same way).
    const reserved = isReserved(e);
    if (!reserved) console.error("[proactive] fire failed:", e.message);
    insertBrainRun({
      module: "proactiveCheck",
      symbol: null,
      startedAt,
      finishedAt: new Date().toISOString(),
      outcome: reserved ? "skipped-reserve" : "error",
      durationMs: Date.now() - started,
      errorText: e.message || String(e),
    });
  } finally {
    runInFlight = false;
  }
}

/**
 * Source modules call this when something might be worth surfacing. The
 * actual decision is the persona's, made after the debounce window quiets
 * down. Multiple calls within the window collapse into one cycle.
 */
export function requestProactiveCheck({ source }) {
  if (!source) return;
  const proCfg = brainConfig("brainProactive");
  if (!proCfg.enabled) return;
  pendingSources.add(source);
  const debounceMs = proCfg.triggerDebounceMs;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    const sources = [...pendingSources];
    pendingSources.clear();
    debounceTimer = null;
    fire(sources.join(",")).catch(e => { if (!isReserved(e)) console.error("[proactive] fire error:", e); });
  }, debounceMs);
}

/**
 * Bypass the debouncer — used by the scheduler periodic floor and the
 * morning kickoff. Cancels any pending debounce so we don't double-fire.
 */
export async function fireProactiveNow({ triggerSource }) {
  if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
  pendingSources.clear();
  await fire(triggerSource);
}

// --- Morning kickoff ---
// Single check that fires once per day at the configured hour:minute. The
// last-fired YYYY-MM-DD is persisted in kv_meta, so a server restart later
// that day does not fire a second kickoff (extra LLM call, and it would drop
// the pending debounced triggers).
const KICKOFF_META_KEY = "proactive:lastKickoffDate";

export function maybeRunMorningKickoff() {
  const proCfg = brainConfig("brainProactive");
  if (!proCfg.enabled) return;
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  if (getMeta(KICKOFF_META_KEY) === today) return;
  const targetH = proCfg.morningKickoffHour;
  const targetM = proCfg.morningKickoffMinute;
  const targetMs = new Date(now);
  targetMs.setHours(targetH, targetM, 0, 0);
  // Catchup: fire if we're past target today and haven't done it yet.
  if (now.getTime() >= targetMs.getTime()) {
    setMeta(KICKOFF_META_KEY, today);
    fireProactiveNow({ triggerSource: "morning-kickoff" })
      .catch(e => { if (!isReserved(e)) console.error("[proactive] kickoff error:", e); });
  }
}
