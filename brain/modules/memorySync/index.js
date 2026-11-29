// Brain module: unified memory sync + eval.
//   • Sync stage: pulls .md files from ~/.claude/memory and
//     ~/.claude/projects/<slug>/memory into `memories` (source='claude-code').
//     Chat memories aren't synced here — those come from Kepler's
//     distillation pipeline writing directly into `memories` (source='chat').
//   • Eval stage: drift check of the claude-code notes vs the source repo's
//     CLAUDE.md + git log → current/outdated/needs-update + classification.
//     Chat and session facts are not evaluated.
//
// Cadence:
//   • Brain scheduler ticks this module every config.intervalSeconds (12h)
//   • Sync runs every tick (idempotent, ~ms when nothing changed)
//   • Eval runs every tick — db.js#listMemoriesNeedingEval handles per-row
//     dedup (NULL OR status='current' older than evalRecheckDays). No
//     separate eval watermark.
//
// META_LAST_SYNC + META_LAST_EVAL are informational telemetry only (UI
// shows "last sync" / "last eval"); they don't gate execution.

import { runSync } from "./sync.js";
import { runEvaluation } from "./evaluator.js";
import { setMeta } from "../../../core/db.js";

export const configKey = "brainMemorySync";
// Its cadence when the config names none: a config with only `enabled` ran it every tick (60 s).
export const intervalSeconds = 12 * 3600;

const META_LAST_SYNC = "memory_last_sync_ms";
const META_LAST_EVAL = "memory_last_eval_ms";

export async function evaluate({ config }) {
  const stages = [];
  let tokensIn = 0, tokensInFresh = 0, tokensInCacheCreate = 0, tokensInCacheRead = 0;
  let tokensOut = 0, cacheReadTokens = 0, costUsd = 0;

  // ── Stage 1: filesystem → DB sync (claude-code only; idempotent).
  const syncStart = Date.now();
  const syncResult = await runSync();
  const syncDuration = Date.now() - syncStart;
  setMeta(META_LAST_SYNC, String(Date.now()));

  stages.push({
    name: "sync",
    durationMs: syncDuration,
    output: {
      total: syncResult.total,
      ingested: syncResult.ingested,
      updated: syncResult.updated,
      unchanged: syncResult.unchanged,
      deleted: syncResult.deleted,
      embedFailures: syncResult.embedFailures,
    },
  });

  // ── Stage 2: drift evaluation of the synced notes.
  const evalStart = Date.now();
  const evalResult = await runEvaluation(config);
  const evalDuration = Date.now() - evalStart;

  tokensIn += evalResult.tokensIn || 0;
  tokensInFresh += evalResult.tokensInFresh || 0;
  tokensInCacheCreate += evalResult.tokensInCacheCreate || 0;
  tokensInCacheRead += evalResult.tokensInCacheRead || 0;
  tokensOut += evalResult.tokensOut || 0;
  cacheReadTokens += evalResult.cacheReadTokens || 0;
  costUsd += evalResult.costUsd || 0;

  setMeta(META_LAST_EVAL, String(Date.now()));

  stages.push({
    name: "eval",
    durationMs: evalDuration,
    tokensIn: evalResult.tokensIn || 0,
    tokensInFresh: evalResult.tokensInFresh || 0,
    tokensInCacheCreate: evalResult.tokensInCacheCreate || 0,
    tokensInCacheRead: evalResult.tokensInCacheRead || 0,
    tokensOut: evalResult.tokensOut || 0,
    output: {
      ran: evalResult.ran,
      reason: evalResult.reason,
      evaluated: evalResult.evaluated,
      current: evalResult.current,
      autoArchived: evalResult.autoArchived,
      needsReview: evalResult.needsReview,
      errors: evalResult.errors,
      batches: evalResult.batches,
    },
  });

  // Every batch failed: an error, not a quiet sync.
  return {
    outcome: evalResult.evaluated > 0 ? "evaluated" : evalResult.errors > 0 ? "error" : "synced",
    stages, tokensIn, tokensOut, cacheReadTokens, costUsd,
  };
}
