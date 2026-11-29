// core/db/usage.js — LLM usage events (tokens, cost) and their aggregates.

import db from "./connection.js";
import "./schema.js";

// ######################## USAGE ########################

const insertUsageStmt = db.prepare(`
  INSERT INTO usage_events
    (ts, caller, model, input, output, cacheCreate, cacheRead, costUsd, requests, durationMs, numTurns, stopReason)
  VALUES (@ts, @caller, @model, @input, @output, @cacheCreate, @cacheRead, @costUsd, @requests, @durationMs, @numTurns, @stopReason)
`);

export function insertUsage(entry) {
  insertUsageStmt.run({
    ts: entry.ts,
    caller: entry.caller ?? null,
    model: entry.model ?? null,
    input: entry.input ?? 0,
    output: entry.output ?? 0,
    cacheCreate: entry.cacheCreate ?? 0,
    cacheRead: entry.cacheRead ?? 0,
    costUsd: entry.costUsd ?? null,
    requests: entry.requests ?? null,
    durationMs: entry.durationMs ?? null,
    numTurns: entry.numTurns ?? null,
    stopReason: entry.stopReason ?? null,
  });
}

const selectUsageAllStmt = db.prepare(`SELECT * FROM usage_events ORDER BY ts ASC`);
export function readAllUsage() {
  return selectUsageAllStmt.all();
}

const selectUsageSinceStmt = db.prepare(
  `SELECT * FROM usage_events WHERE ts >= ? ORDER BY ts ASC`
);
export function readUsageSince(sinceIso) {
  return selectUsageSinceStmt.all(sinceIso);
}

const selectUsageTotalsStmt = db.prepare(`
  SELECT
    COUNT(*) AS calls,
    COALESCE(SUM(input), 0) AS input,
    COALESCE(SUM(output), 0) AS output,
    COALESCE(SUM(cacheCreate), 0) AS cacheCreate,
    COALESCE(SUM(cacheRead), 0) AS cacheRead,
    COALESCE(SUM(costUsd), 0) AS costUsd,
    COALESCE(SUM(requests), 0) AS requests
  FROM usage_events
`);
export function readUsageAllTimeTotals() {
  return selectUsageTotalsStmt.get();
}

const selectRecentUsageStmt = db.prepare(
  `SELECT * FROM usage_events ORDER BY ts DESC LIMIT ?`
);
export function readRecentUsage(limit = 50) {
  return selectRecentUsageStmt.all(limit);
}

// Notional cost of the atlas's LLM calls (callers atlas-*, or the one given) since a moment.
export const readAtlasCostSince = (sinceIso, caller = "atlas-%") => db.prepare(`SELECT COALESCE(SUM(costUsd), 0) AS c FROM usage_events WHERE ts >= ? AND caller LIKE ?`).get(sinceIso, caller).c;
