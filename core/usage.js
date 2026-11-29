import { insertUsage, readAllUsage, readUsageSince, readUsageAllTimeTotals, readRecentUsage } from "./db.js";
import { noteSpend, noteRequests, byOwner } from "../assistant/claudeReserve.js";

// Record a single model call. A Claude SDK call passes the `result` event payload from the SDK stream (which carries
// usage + cost); a Copilot call (core/acpLlm.js) passes its counts and the premium requests it used — Copilot reports
// no dollars. A call the owner did not start (`interactive` false, outside forOwner) counts against the day's
// background budget.
export function recordUsage({ caller, model, resultEvent, input, output, cacheCreate, cacheRead, requests = null, stopReason, durationMs, interactive = false }) {
  const usage = resultEvent?.usage ?? {};
  const entry = {
    ts: new Date().toISOString(),
    caller,                           // "chat" | "reflect" | a background task's name
    model: model ?? null,
    input: input ?? usage.input_tokens ?? 0,
    output: output ?? usage.output_tokens ?? 0,
    cacheCreate: cacheCreate ?? usage.cache_creation_input_tokens ?? 0,
    cacheRead: cacheRead ?? usage.cache_read_input_tokens ?? 0,
    costUsd: resultEvent?.total_cost_usd ?? null,
    requests,
    durationMs: durationMs ?? resultEvent?.duration_ms ?? null,
    numTurns: resultEvent?.num_turns ?? null,
    stopReason: stopReason ?? resultEvent?.stop_reason ?? null,
  };
  insertUsage(entry);
  if (!interactive && !byOwner()) { noteSpend(entry.costUsd ?? 0); noteRequests(entry.requests ?? 0); }
  return entry;
}

function emptyTotals() {
  return { calls: 0, input: 0, output: 0, cacheCreate: 0, cacheRead: 0, costUsd: 0, requests: 0 };
}

function addTo(agg, e) {
  agg.calls += 1;
  agg.input += e.input || 0;
  agg.output += e.output || 0;
  agg.cacheCreate += e.cacheCreate || 0;
  agg.cacheRead += e.cacheRead || 0;
  agg.costUsd += e.costUsd || 0;
  agg.requests += e.requests || 0;
}

// Returns:
// {
//   totals: { today, last24h, last7d, allTime }
//   byCaller: { askKepler: {...}, reflect: {...}, ... }  (last 7d)
//   byModel: { "claude-sonnet-4-6": {...}, ... }         (last 7d)
//   byDay: [{ day: "2026-04-14", ...totals }, ...]       (last 14 days)
//   recent: [entry, ...]                                  (last 50 entries newest-first)
// }
export function aggregateUsage() {
  const now = Date.now();
  const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
  const fourteenDaysAgo = new Date(now - 14 * 24 * 3600 * 1000).toISOString();

  // Only load last 14 days from DB (covers today, 24h, 7d, byDay)
  const recent14d = readUsageSince(fourteenDaysAgo);

  // AllTime totals via SQL aggregate (O(1) in JS)
  const allTimeRow = readUsageAllTimeTotals();
  const totals = {
    today: emptyTotals(),
    last24h: emptyTotals(),
    last7d: emptyTotals(),
    allTime: {
      calls: allTimeRow.calls,
      input: allTimeRow.input,
      output: allTimeRow.output,
      cacheCreate: allTimeRow.cacheCreate,
      cacheRead: allTimeRow.cacheRead,
      costUsd: allTimeRow.costUsd,
      requests: allTimeRow.requests,
    },
  };
  const byCaller = {};
  const byModel = {};
  const byDayMap = new Map();
  const byDayModelMap = new Map();

  for (const e of recent14d) {
    const t = new Date(e.ts).getTime();
    const ageMs = now - t;
    if (t >= startOfToday.getTime()) addTo(totals.today, e);
    if (ageMs <= 24 * 3600 * 1000) addTo(totals.last24h, e);
    if (ageMs <= 7 * 24 * 3600 * 1000) {
      addTo(totals.last7d, e);
      const callerKey = e.caller || "unknown";
      if (!byCaller[callerKey]) byCaller[callerKey] = emptyTotals();
      addTo(byCaller[callerKey], e);
      const modelKey = e.model || "unknown";
      if (!byModel[modelKey]) byModel[modelKey] = emptyTotals();
      addTo(byModel[modelKey], e);
    }
    // All rows are within 14d by definition of the query
    const day = new Date(e.ts).toISOString().slice(0, 10);
    if (!byDayMap.has(day)) byDayMap.set(day, { day, ...emptyTotals() });
    addTo(byDayMap.get(day), e);
    if (!byDayModelMap.has(day)) byDayModelMap.set(day, {});
    const modelKey = e.model || "unknown";
    const dayModels = byDayModelMap.get(day);
    dayModels[modelKey] = (dayModels[modelKey] || 0) + (e.costUsd || 0);
  }

  const byDay = Array.from(byDayMap.values()).sort((a, b) => a.day.localeCompare(b.day));
  const byDayModel = Array.from(byDayModelMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, models]) => ({ day, models }));
  const recent = readRecentUsage(50);

  return { totals, byCaller, byModel, byDay, byDayModel, recent };
}

// Hourly buckets for the HUD token chart, oldest first; the last bucket is
// the current (partial) hour. fresh = input + output + cache writes — the
// tokens a call actually adds; cache reads are counted apart because they
// dominate the raw count while costing a fraction.
export function hourlyUsage(hours = 24) {
  const HOUR = 3_600_000;
  const end = Math.floor(Date.now() / HOUR) * HOUR + HOUR;
  const start = end - hours * HOUR;
  const buckets = Array.from({ length: hours }, (_, i) => ({
    start: new Date(start + i * HOUR).toISOString(),
    fresh: 0, cacheRead: 0, calls: 0, costUsd: 0,
  }));
  for (const e of readUsageSince(new Date(start).toISOString())) {
    const b = buckets[Math.floor((new Date(e.ts).getTime() - start) / HOUR)];
    if (!b) continue;
    b.fresh += (e.input || 0) + (e.output || 0) + (e.cacheCreate || 0);
    b.cacheRead += e.cacheRead || 0;
    b.calls += 1;
    b.costUsd += e.costUsd || 0;
  }
  return { hours, buckets };
}
