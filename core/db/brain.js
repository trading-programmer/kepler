// core/db/brain.js — brain runs, insights, proactive messages, briefings.

import db from "./connection.js";
import "./schema.js";

const insertInsightStmt = db.prepare(`
  INSERT INTO insights (ts, eventsConsidered, lookbackHours, summary, observations, tone, rawText)
  VALUES (@ts, @eventsConsidered, @lookbackHours, @summary, @observations, @tone, @rawText)
`);

export function insertInsight(insight) {
  insertInsightStmt.run({
    ts: insight.ts,
    eventsConsidered: insight.eventsConsidered ?? null,
    lookbackHours: insight.lookbackHours ?? null,
    summary: insight.summary ?? "",
    observations: JSON.stringify(insight.observations ?? []),
    tone: insight.tone ?? "calm",
    rawText: insight.rawText ?? null,
  });
}

const selectRecentInsightsStmt = db.prepare(`SELECT * FROM insights ORDER BY ts DESC LIMIT ?`);

function hydrateInsight(row) {
  if (!row) return null;
  return {
    id: row.id,
    ts: row.ts,
    eventsConsidered: row.eventsConsidered,
    lookbackHours: row.lookbackHours,
    summary: row.summary,
    observations: row.observations ? JSON.parse(row.observations) : [],
    tone: row.tone,
    rawText: row.rawText ?? undefined,
    acknowledgedAt: row.acknowledged_at ?? null,
    feedback: row.feedback ?? null,
  };
}

export function readRecentInsightRows(limit = 20) {
  return selectRecentInsightsStmt.all(limit).map(hydrateInsight);
}

const acknowledgeInsightStmt = db.prepare(`
  UPDATE insights
  SET acknowledged_at = @acknowledgedAt, feedback = @feedback
  WHERE id = @id
`);

export function acknowledgeInsight(id, { feedback = null, acknowledgedAt = new Date().toISOString() } = {}) {
  const result = acknowledgeInsightStmt.run({ id, acknowledgedAt, feedback });
  return result.changes > 0;
}

const selectAckedFeedbackSinceStmt = db.prepare(`
  SELECT id, ts, summary, acknowledged_at, feedback
  FROM insights
  WHERE acknowledged_at IS NOT NULL
    AND feedback IS NOT NULL AND feedback != ''
    AND acknowledged_at >= @sinceIso
  ORDER BY acknowledged_at DESC
  LIMIT @limit
`);

export function readRecentAckedFeedback({ sinceIso, limit = 10 }) {
  return selectAckedFeedbackSinceStmt.all({ sinceIso, limit }).map(r => ({
    id: r.id,
    insightTs: r.ts,
    summary: r.summary,
    acknowledgedAt: r.acknowledged_at,
    feedback: r.feedback,
  }));
}

// ######################## BRIEFINGS ########################

export function insertBriefing({ id, content, sources, generatedAt, pages = null }) {
  db.prepare('INSERT INTO briefings (id, content, sources, generatedAt, pages) VALUES (?, ?, ?, ?, ?)').run(id, content, JSON.stringify(sources), generatedAt, pages ? JSON.stringify(pages) : null);
  // prune old — keep last 30
  db.prepare('DELETE FROM briefings WHERE id NOT IN (SELECT id FROM briefings ORDER BY generatedAt DESC LIMIT 30)').run();
}

export function getLatestBriefing() {
  return db.prepare('SELECT * FROM briefings ORDER BY generatedAt DESC LIMIT 1').get() || null;
}

export function getBriefingForDate(dateStr) {
  // dateStr like '2026-04-18'
  return db.prepare("SELECT * FROM briefings WHERE generatedAt LIKE ? ORDER BY generatedAt DESC LIMIT 1").get(dateStr + '%') || null;
}

// The editions' days, newest first (the News station's archive): each generatedAt, the day read from it by the caller.
export const readBriefingTimes = () => db.prepare('SELECT generatedAt FROM briefings ORDER BY generatedAt DESC').all().map((r) => r.generatedAt);
export const getBriefingAt = (generatedAt) => db.prepare('SELECT * FROM briefings WHERE generatedAt = ?').get(generatedAt) || null;

// ######################## BRAIN ########################

const insertBrainRunStmt = db.prepare(`
  INSERT INTO brain_runs
    (module, symbol, startedAt, finishedAt, outcome, stagesJson, alertId,
     tokensIn, tokensOut, cacheReadTokens, costUsd, durationMs, errorText)
  VALUES
    (@module, @symbol, @startedAt, @finishedAt, @outcome, @stagesJson, @alertId,
     @tokensIn, @tokensOut, @cacheReadTokens, @costUsd, @durationMs, @errorText)
`);

export function insertBrainRun(run) {
  const info = insertBrainRunStmt.run({
    module: run.module,
    symbol: run.symbol ?? null,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt ?? null,
    outcome: run.outcome,
    stagesJson: run.stages ? JSON.stringify(run.stages) : null,
    alertId: run.alertId ?? null,
    tokensIn: run.tokensIn ?? 0,
    tokensOut: run.tokensOut ?? 0,
    cacheReadTokens: run.cacheReadTokens ?? 0,
    costUsd: run.costUsd ?? 0,
    durationMs: run.durationMs ?? null,
    errorText: run.errorText ?? null,
  });
  return info.lastInsertRowid;
}

const selectBrainRunsStmt = db.prepare(`
  SELECT * FROM brain_runs
  WHERE (@module IS NULL OR module = @module)
    AND (@symbol IS NULL OR symbol = @symbol)
    AND (@outcome IS NULL OR outcome = @outcome)
  ORDER BY startedAt DESC
  LIMIT @limit
`);

export function listBrainRuns({ module = null, symbol = null, outcome = null, limit = 100 } = {}) {
  return selectBrainRunsStmt.all({ module, symbol, outcome, limit }).map(hydrateBrainRun);
}

const selectBrainRunByIdStmt = db.prepare(`SELECT * FROM brain_runs WHERE id = ?`);
export function getBrainRun(id) {
  const row = selectBrainRunByIdStmt.get(id);
  return row ? hydrateBrainRun(row) : null;
}

function hydrateBrainRun(row) {
  let stages = null;
  if (row.stagesJson) {
    try { stages = JSON.parse(row.stagesJson); } catch { /* leave raw */ }
  }
  return { ...row, stages };
}

const pruneBrainRunsStmt = db.prepare(`DELETE FROM brain_runs WHERE startedAt < ?`);
export function pruneBrainRuns(beforeIso) {
  return pruneBrainRunsStmt.run(beforeIso).changes;
}

const selectBrainCostSinceStmt = db.prepare(`
  SELECT COALESCE(SUM(costUsd), 0) AS total
  FROM brain_runs
  WHERE module = ? AND startedAt >= ?
`);
export function brainCostSince(module, sinceIso) {
  return selectBrainCostSinceStmt.get(module, sinceIso).total;
}

const selectBrainTokensSinceStmt = db.prepare(`
  SELECT COALESCE(SUM(tokensIn), 0) + COALESCE(SUM(tokensOut), 0) AS total
  FROM brain_runs
  WHERE module = ? AND startedAt >= ?
`);
export function brainTokensSince(module, sinceIso) {
  return selectBrainTokensSinceStmt.get(module, sinceIso).total;
}

const selectLastBrainStartedAtStmt = db.prepare(`
  SELECT MAX(startedAt) AS lastStartedAt
  FROM brain_runs
  WHERE module = ?
    AND ((? IS NULL AND symbol IS NULL) OR symbol = ?)
`);
export function lastBrainStartedAt(module, symbol) {
  const row = selectLastBrainStartedAtStmt.get(module, symbol, symbol);
  return row?.lastStartedAt || null;
}

// ######################## PROACTIVE MESSAGES ########################

const _insertProactiveMessage = db.prepare(`
  INSERT INTO proactive_messages
    (createdAt, severity, triggerSource, message, route, sourcesJson, audioPath, dispatchedAt, picturesJson, origin, place)
  VALUES
    (@createdAt, @severity, @triggerSource, @message, @route, @sourcesJson, @audioPath, @dispatchedAt, @picturesJson, @origin, @place)
`);

const attachOfferStmt = db.prepare(`
  UPDATE proactive_messages SET offerJson = ?, offerExpiresAt = ?, offerStatus = 'pending' WHERE id = ?
`);
export function attachOffer(id, offer, expiresAtIso) {
  return attachOfferStmt.run(JSON.stringify(offer), expiresAtIso, id).changes;
}
const readPendingOfferStmt = db.prepare(`
  SELECT id, createdAt, message, offerJson, offerExpiresAt FROM proactive_messages
  WHERE offerStatus = 'pending' AND offerExpiresAt > ?
  ORDER BY createdAt DESC LIMIT 1
`);
export function readPendingOffer() {
  const r = readPendingOfferStmt.get(new Date().toISOString());
  if (!r) return null;
  let offer = null;
  try { offer = JSON.parse(r.offerJson); } catch { return null; }
  return { id: r.id, createdAt: r.createdAt, message: r.message, offer, expiresAt: r.offerExpiresAt };
}
const setOfferStatusStmt = db.prepare(`UPDATE proactive_messages SET offerStatus = ? WHERE id = ?`);
export function setOfferStatus(id, status) {
  return setOfferStatusStmt.run(status, id).changes;
}
const expireOffersStmt = db.prepare(`
  UPDATE proactive_messages SET offerStatus = 'expired' WHERE offerStatus = 'pending' AND offerExpiresAt <= ?
`);
export function expireStaleOffers() {
  return expireOffersStmt.run(new Date().toISOString()).changes;
}
const countOffersSinceStmt = db.prepare(`
  SELECT COUNT(*) n FROM proactive_messages WHERE offerJson IS NOT NULL AND createdAt >= ?
`);
export function countOffersSince(iso) {
  return countOffersSinceStmt.get(iso).n;
}
const offerStatsStmt = db.prepare(`
  SELECT offerStatus AS status, COUNT(*) n FROM proactive_messages
  WHERE offerJson IS NOT NULL AND createdAt >= ? GROUP BY offerStatus
`);
export function offerStats(sinceIso) {
  return offerStatsStmt.all(sinceIso);
}

export function insertProactiveMessage({
  severity, triggerSource, message, route, sources, audioPath = null, dispatchedAt = null, pictures = [], origin = null, place = null,
}) {
  const info = _insertProactiveMessage.run({
    createdAt: new Date().toISOString(),
    severity,
    triggerSource: triggerSource ?? null,
    message,
    route,
    sourcesJson: sources ? JSON.stringify(sources) : null,
    audioPath,
    dispatchedAt,
    picturesJson: pictures.length ? JSON.stringify(pictures) : null,
    origin,
    place,
  });
  return info.lastInsertRowid;
}

// Voice messages are only worth speaking while fresh. Older unclaimed rows
// (companion was down, or the server died between insert and TTS) are never
// claimed and get retired to 'chat' — text stays in the dashboard history.
// A done-notice (pushDone) is a 'phone' row that is spoken too: claimed the same
// way while undispatched, and retired without losing its route (the phone shows it).
const PROACTIVE_VOICE_MAX_AGE_MS = 15 * 60_000;

const _claimNextPendingVoice = db.prepare(`
  SELECT id, createdAt, severity, message, audioPath, sourcesJson, triggerSource
  FROM proactive_messages
  WHERE route IN ('voice', 'phone') AND dispatchedAt IS NULL AND audioPath IS NOT NULL AND createdAt >= @cutoff
  ORDER BY createdAt ASC
  LIMIT 1
`);

const _retireStaleVoice = db.prepare(`
  UPDATE proactive_messages SET route = CASE route WHEN 'voice' THEN 'chat' ELSE route END, dispatchedAt = @now
  WHERE route IN ('voice', 'phone') AND dispatchedAt IS NULL AND createdAt < @cutoff
  RETURNING id, audioPath
`);

const _markProactiveDispatched = db.prepare(`
  UPDATE proactive_messages SET dispatchedAt = @dispatchedAt WHERE id = @id
`);

// Returns the retired rows ({id, audioPath}) so the caller can drop their MP3s.
export function retireStaleVoiceMessages() {
  const now = Date.now();
  return _retireStaleVoice.all({
    now: new Date(now).toISOString(),
    cutoff: new Date(now - PROACTIVE_VOICE_MAX_AGE_MS).toISOString(),
  });
}

export function nextPendingVoiceMessage() {
  const row = _claimNextPendingVoice.get({ cutoff: new Date(Date.now() - PROACTIVE_VOICE_MAX_AGE_MS).toISOString() });
  if (!row) return null;
  return {
    ...row,
    sources: row.sourcesJson ? JSON.parse(row.sourcesJson) : null,
  };
}

export function markProactiveDispatched(id, dispatchedAt = new Date().toISOString()) {
  _markProactiveDispatched.run({ id, dispatchedAt });
}

const _setProactiveAudioPath = db.prepare(`
  UPDATE proactive_messages SET audioPath = @audioPath WHERE id = @id
`);

export function setProactiveAudioPath(id, audioPath) {
  _setProactiveAudioPath.run({ id, audioPath });
}

const _setProactiveRoute = db.prepare(`
  UPDATE proactive_messages SET route = @route, dispatchedAt = @dispatchedAt WHERE id = @id
`);

export function setProactiveRoute(id, route, dispatchedAt = new Date().toISOString()) {
  _setProactiveRoute.run({ id, route, dispatchedAt });
}

const _recentProactiveMessages = db.prepare(`
  SELECT id, createdAt, severity, message, route, triggerSource, dispatchedAt, picturesJson, origin, place
  FROM proactive_messages
  ORDER BY createdAt DESC, rowid DESC
  LIMIT @limit
`);

export function recentProactiveMessages(limit = 50) {
  return _recentProactiveMessages.all({ limit }).map(({ picturesJson, ...m }) => ({ ...m, pictures: picturesJson ? JSON.parse(picturesJson) : [] }));
}
