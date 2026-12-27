// core/db/runs.js — the runs Kepler starts (session_runs) and their events, and the sessions it hosted.

import db from "./connection.js";
import "./schema.js";

const insertSessionRunStmt = db.prepare(`
  INSERT INTO session_runs (id, kind, template, input, title, repoPath, workspace, model, useCopilot, resumedFrom, teamsChatId, teamsChatName, mine, status, createdAt, updatedAt)
  VALUES (@id, @kind, @template, @input, @title, @repoPath, @workspace, @model, @useCopilot, @resumedFrom, @teamsChatId, @teamsChatName, @mine, 'queued', @now, @now)
`);
export function insertSessionRun(r) {
  const now = new Date().toISOString();
  insertSessionRunStmt.run({
    id: r.id, kind: r.kind, template: r.template ?? null, input: r.input,
    title: r.title ?? null,
    repoPath: r.repoPath ?? null, workspace: r.workspace ?? 'live',
    model: r.model ?? null, useCopilot: r.useCopilot ? 1 : 0,
    resumedFrom: r.resumedFrom ?? null,
    teamsChatId: r.teamsChatId ?? null, teamsChatName: r.teamsChatName ?? null, mine: r.mine === false ? 0 : 1, now,
  });
  return r.id;
}

const updateSessionRunStmt = db.prepare(`
  UPDATE session_runs SET
    status = COALESCE(@status, status),
    sessionId = COALESCE(@sessionId, sessionId),
    error = @error,
    costUsd = COALESCE(@costUsd, costUsd),
    freshTokens = COALESCE(@freshTokens, freshTokens),
    cacheReadTokens = COALESCE(@cacheReadTokens, cacheReadTokens),
    requests = COALESCE(@requests, requests),
    updatedAt = @now
  WHERE id = @id
`);
export function updateSessionRun(id, { status = null, sessionId = null, error = null, costUsd = null, freshTokens = null, cacheReadTokens = null, requests = null } = {}) {
  updateSessionRunStmt.run({ id, status, sessionId, error, costUsd, freshTokens, cacheReadTokens, requests, now: new Date().toISOString() });
}

const getSessionRunStmt = db.prepare(`SELECT * FROM session_runs WHERE id = ?`);
export function getSessionRun(id) { return getSessionRunStmt.get(id) ?? null; }

// Only their ids, by the index: a run's input is long, and the start waits for this.
const openSessionRunsStmt = db.prepare(`SELECT id FROM session_runs WHERE status IN ('queued', 'running')`).pluck();
export function openSessionRuns() { return openSessionRunsStmt.all(); }

const addRunEventStmt = db.prepare(`
  INSERT INTO session_run_events (runId, ts, type, summary, dataJson)
  VALUES (@runId, @ts, @type, @summary, @dataJson)
`);
export function addRunEvent(runId, { type, summary = null, data = null }) {
  addRunEventStmt.run({
    runId, ts: new Date().toISOString(), type, summary,
    dataJson: data ? JSON.stringify(data) : null,
  });
}

// Newest event of one type (a run's result: its owner reads the verdict from it).
const readLatestRunEventStmt = db.prepare(`
  SELECT * FROM session_run_events WHERE runId = ? AND type = ? ORDER BY id DESC LIMIT 1
`);
export function readLatestRunEvent(runId, type) {
  const r = readLatestRunEventStmt.get(runId, type);
  return r ? { ...r, data: r.dataJson ? JSON.parse(r.dataJson) : null } : null;
}

// What a run last said itself, not how it ended ("Run ended: error_max_budget_usd" is the runner's): its finding so
// far when it was cut off before its answer.
const lastRunWordsStmt = db.prepare(`
  SELECT summary FROM session_run_events WHERE runId = ? AND type = 'result' AND summary NOT LIKE 'Run ended:%' ORDER BY id DESC LIMIT 1
`);
export function readLastRunWords(runId) {
  return lastRunWordsStmt.get(runId)?.summary ?? null;
}

const sessionRunBySessionIdStmt = db.prepare(`SELECT mine FROM session_runs WHERE sessionId = ? LIMIT 1`);
export function isOrchestratedSession(sessionId) {
  return !!sessionRunBySessionIdStmt.get(sessionId);
}
// A session Kepler hosted for the owner (assistant/sessionHost.js): their own work, though its transcript says sdk-ts.
const markHostedStmt = db.prepare(`INSERT INTO hosted_sessions (sessionId, at) VALUES (?, ?) ON CONFLICT(sessionId) DO NOTHING`);
export const markHostedSession = (sessionId) => markHostedStmt.run(sessionId, new Date().toISOString());
const hostedStmt = db.prepare(`SELECT 1 FROM hosted_sessions WHERE sessionId = ?`);
export const isHostedSession = (sessionId) => !!hostedStmt.get(sessionId);
// A run whose owner keeps its findings itself (a fact check, an on-call round): nothing to mine from its transcript —
// its claims are unjudged, and a fact check mining its own checks would feed itself.
export const isUnminedSession = (sessionId) => sessionRunBySessionIdStmt.get(sessionId)?.mine === 0;

const sumRunTokensStmt = db.prepare(`
  SELECT COALESCE(SUM(freshTokens), 0) AS fresh, COALESCE(SUM(cacheReadTokens), 0) AS cacheRead
  FROM session_runs WHERE title LIKE ? || '%' AND createdAt >= ?
`);
export function sumRunTokensSince(titlePrefix, sinceIso) { return sumRunTokensStmt.get(titlePrefix, sinceIso); }
