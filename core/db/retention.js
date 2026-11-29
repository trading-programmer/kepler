// core/db/retention.js — deletes rows older than their table's retention window (daily maintenance).

import db from "./connection.js";
import "./schema.js";

const _pruneAuditLog = db.prepare(`DELETE FROM audit_log WHERE ts < ?`);
const _pruneUsageEvents = db.prepare(`DELETE FROM usage_events WHERE ts < ?`);
const _pruneEmbeddings = db.prepare(`DELETE FROM embeddings WHERE timestamp < ?`);
const _pruneSpotifyListens = db.prepare(`DELETE FROM spotify_listens WHERE playedAt < ?`);
const _pruneLearningEvents = db.prepare(`DELETE FROM learning_events WHERE timestamp < ?`);
// Tables that would only grow: a run's events once it is long over, CI runs and insights past what anything reads. The
// watchdog module prunes its own (brain/modules/onCall/store.js).
const _pruneRunEvents = db.prepare(`DELETE FROM session_run_events WHERE ts < ?`);
// A run goes with its events: what follows a run reads it while its owner waits, budgets sum a week, the watchdog eval
// needs its transcript (Claude Code keeps 30 days), and without its events a run reads as one that ended without an
// answer.
const _pruneRuns = db.prepare(`DELETE FROM session_runs WHERE updatedAt < ?`);
const _pruneGithubRuns = db.prepare(`DELETE FROM github_runs WHERE updated_at < ?`);
const _pruneInsights = db.prepare(`DELETE FROM insights WHERE ts < ?`);

export function pruneOldData(retentionConfig = {}) {
  const defaults = { audit_log: 30, usage_events: 90, embeddings: 60, spotify_listens: 180, learning_events: 90,
    session_run_events: 60, session_runs: 60, github_runs: 90, insights: 90 };
  const cfg = { ...defaults, ...retentionConfig };
  let total = 0;
  for (const [table, days] of Object.entries(cfg)) {
    const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
    const stmts = { audit_log: _pruneAuditLog, usage_events: _pruneUsageEvents, embeddings: _pruneEmbeddings, spotify_listens: _pruneSpotifyListens, learning_events: _pruneLearningEvents,
      session_run_events: _pruneRunEvents, session_runs: _pruneRuns, github_runs: _pruneGithubRuns, insights: _pruneInsights };
    const stmt = stmts[table];
    if (!stmt) continue;
    total += stmt.run(cutoff).changes;
  }
  return total;
}
