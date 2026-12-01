// assistant/factTrust.js — how far a fact of the knowledge net can be trusted, one rule for every view of it: the
// Knowledge Net station (plugins/knowledge-net) and the Teams station's context panel (assistant/teamsContext.js).
const DOUBT = new Set(["pending", "needs-update", "outdated"]);

// Stale once its validity ran out; doubtful while the evaluator doubts it, a fact check is open on it or its check came
// back false; confirmed when confirmed (a check or the owner) or one of the owner's own notes; else plain.
// f: { source, confirmedAt, evaluation, validUntil }; check: its fact_checks row ({ state, answer, verdict }).
export function trustOf(f, check, now = new Date().toISOString()) {
  if (f.validUntil && f.validUntil <= now) return "stale";
  if (DOUBT.has(f.evaluation)) return "doubtful";
  if (check && (check.state !== "done" || check.answer === "false" || (check.answer == null && check.verdict === "refuted"))) return "doubtful";
  if (f.confirmedAt || f.source === "claude-code") return "confirmed";
  return "plain";
}
