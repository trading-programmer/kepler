// core/db/factChecks.js — the fact checks (assistant/factChecks.js): which facts a run checked
// against their sources and what the owner answered.

import db from "./connection.js";
import "./schema.js";

// The owner's answer on a fact holds this long: meanwhile the evaluator does not put the note back to them (an answer
// that changes a note's file would otherwise have the evaluator flag the new text at once).
export const ANSWER_HOLDS_MS = 60 * 86_400_000;
// A True on one of the owner's notes holds while the note reads as it did then, however long.
// check: the fact_checks row's name; noteHash: the expression of the note's content_hash.
export const TRUE_HOLDS = (check, noteHash) => `(${check}.answer = 'true' AND ${check}.contentHash IS NOT NULL AND ${check}.contentHash = ${noteHash})`;
// Whether the owner's answer holds: a False or their own words for ANSWER_HOLDS_MS — they change the note themselves; a
// True on a note only by TRUE_HOLDS, not by its age (a rewritten note must not stay out of evaluation); a True on a fact
// without a file, or given before its hash was kept, for ANSWER_HOLDS_MS. Nor an answer from before the fact's expiry,
// once it passed (expiry: the expression of its valid_until).
// since: the parameter the hold starts at. Never NULL: a row the owner never answered holds nothing.
// Only the owner's own answers hold (decidedBy NULL), not the assistant's research: a note it decided is judged again on
// the evaluator's own schedule; flagged again, it is researched again.
export const ANSWER_HOLDS = (check, noteHash, since = "@since", expiry = null) => `(${check}.decidedBy IS NULL AND COALESCE((${check}.answeredAt >= ${since}
  AND (${check}.answer != 'true' OR ${check}.contentHash IS NULL OR ${noteHash} IS NULL)) OR ${TRUE_HOLDS(check, noteHash)}, 0)${expiry
    ? ` AND NOT COALESCE(${expiry} < strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AND ${check}.answeredAt < ${expiry}, 0)` : ""})`;
const ANSWERED = `state = 'done' AND answer IN ('true', 'false', 'other')
  AND ${ANSWER_HOLDS("fact_checks", "(SELECT content_hash FROM memories WHERE id = fact_checks.fact)", "@since", "(SELECT valid_until FROM memories WHERE id = fact_checks.fact)")}`;
export const ownerAnsweredSince = (fact, since) => !!db.prepare(`SELECT 1 FROM fact_checks WHERE fact = @fact AND ${ANSWERED}`).get({ fact, since });

// The notes pending although the owner answered them within the hold: the answer stands, the evaluator's flag is rejected.
export function releaseAnsweredNotes(since) {
  return db.prepare(`UPDATE memories SET review_state = 'rejected', reviewed_at = @now WHERE review_state = 'pending' AND archived_at IS NULL
    AND id IN (SELECT fact FROM fact_checks WHERE ${ANSWERED})`).run({ since, now: new Date().toISOString() }).changes;
}

// Facts that want a check: the evaluator's pending verdicts on the owner's notes, then the facts chat and the workers
// recalled, most recalled first. A synced note is the evaluator's (it only comes when it is pending), a pinned fact
// nobody's. A note pending again whose check is done comes back (checkId: that row is reopened) once the owner's answer
// on it has run out, or when they never answered it. A confirmed fact is settled (a fact check's correction is
// confirmed as it is stored). Nor the owner's answers to watchdog alerts (source "oncall"): a record of their verdict, not a claim.
// Nor a fact written from a Jira story (source "jira", assistant/jiraKnowledge.js): Jira is its source, so a check read
// the story again to confirm it ($0.29 and $0.42 for two such checks, 2026-11-30); the story's next change writes it anew.
// Recalled twice, not once: a single session's searches would queue a run for every fact they touched. Read through
// idx_memories_checkable (core/db/schema.js), not from the table with its embeddings.
export function factCheckCandidates({ limit = 50, now = Date.now() } = {}) {
  return db.prepare(`SELECT m.id, CASE WHEN m.source = 'chat' AND m.source_context LIKE '%"kind":"reflection"%' THEN 'reflection' ELSE m.source END AS source, m.review_state AS reviewState, f.id AS checkId FROM memories m LEFT JOIN fact_checks f ON f.fact = m.id
    WHERE (f.id IS NULL OR (m.review_state = 'pending' AND f.state = 'done' AND NOT ${ANSWER_HOLDS("f", "m.content_hash", "@since", "m.valid_until")}))
      AND m.archived_at IS NULL AND (m.valid_until IS NULL OR m.valid_until > @now OR m.source = 'claude-code') AND m.protected_flag = 0
      AND (m.review_state = 'pending' OR (m.recall_count >= 2 AND m.source NOT IN ('claude-code', 'oncall', 'watchdog', 'jira') AND m.confirmed_at IS NULL))
    ORDER BY (m.review_state = 'pending') DESC, m.recall_count DESC, m.id LIMIT @limit`)
    .all({ now: new Date(now).toISOString(), since: new Date(now - ANSWER_HOLDS_MS).toISOString(), limit });
}

export function insertFactCheck({ fact, origin, source, state }) {
  return Number(db.prepare(`INSERT INTO fact_checks (fact, origin, source, state, createdAt) VALUES (?, ?, ?, ?, ?)`)
    .run(fact, origin, source ?? null, state, new Date().toISOString()).lastInsertRowid);
}

// A done check asked again from the start (factCheckCandidates' checkId): its row, the fact being unique.
export function reopenFactCheck(id, { origin, source, state }) {
  db.prepare(`UPDATE fact_checks SET origin = @origin, source = @source, state = @state, attempts = 0, runId = NULL, verdict = NULL,
    evidence = NULL, correction = NULL, question = NULL, cardId = NULL, answer = NULL, reason = NULL, contentHash = NULL, createdAt = @now,
    checkedAt = NULL, askedAt = NULL, answeredAt = NULL, help = NULL, assisted = 0 WHERE id = @id`)
    .run({ id, origin, source: source ?? null, state, now: new Date().toISOString() });
}

const FIELDS = new Set(["state", "attempts", "runId", "verdict", "evidence", "correction", "question", "cardId", "answer", "reason", "checkedAt", "askedAt", "answeredAt", "help", "assisted", "contentHash", "decidedBy"]);
export function updateFactCheck(id, fields) {
  const keys = Object.keys(fields);
  for (const k of keys) if (!FIELDS.has(k)) throw new Error(`fact_checks has no field ${k}`);
  if (keys.length) db.prepare(`UPDATE fact_checks SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run({ ...fields, id });
}

export const getFactCheck = (id) => db.prepare(`SELECT * FROM fact_checks WHERE id = ?`).get(id) ?? null;
// The checks of these facts, as the trust rule reads them (assistant/factTrust.js): { fact, state, answer, verdict }.
export const readFactChecksOf = (ids) => (ids.length
  ? db.prepare(`SELECT fact, state, answer, verdict FROM fact_checks WHERE fact IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids)) : []);

// The checks in a state, in the order they are worked on: pending notes first, then the most recalled facts.
export function readFactChecks(state, { limit = 100 } = {}) {
  return db.prepare(`SELECT f.* FROM fact_checks f LEFT JOIN memories m ON m.id = f.fact WHERE f.state = ?
    ORDER BY (f.origin = 'review') DESC, COALESCE(m.recall_count, 0) DESC, f.id LIMIT ?`).all(state, limit);
}

// The phone's Training tab (assistant/factChecks.js trainingCards): the open questions, the asked one too — a verified
// recommendation first, then a lean, then none.
export function readTrainingChecks(limit) {
  return db.prepare(`SELECT f.* FROM fact_checks f LEFT JOIN memories m ON m.id = f.fact WHERE f.state IN ('ask', 'asked')
    ORDER BY COALESCE(json_extract(f.help, '$.state') = 'done', 0) + COALESCE(json_extract(f.help, '$.verified') = 1, 0) DESC,
      (f.origin = 'review') DESC, COALESCE(m.recall_count, 0) DESC, f.id
    LIMIT ?`).all(limit);
}

// The open questions whose Help me run still reads.
export const readFactChecksHelping = () =>
  db.prepare(`SELECT * FROM fact_checks WHERE state IN ('ask', 'asked') AND json_extract(help, '$.state') = 'running'`).all();

// The facts waiting for the owner's answer (the hygiene leaves them to the owner).
export const factsAwaitingOwner = () => new Set(db.prepare(`SELECT fact FROM fact_checks WHERE state IN ('ask', 'asked')`).all().map((r) => r.fact));

// The last time the owner answered or was asked (the next question waits its turn after it).
export const lastFactQuestionAt = () => db.prepare(`SELECT MAX(COALESCE(answeredAt, askedAt)) AS at FROM fact_checks WHERE askedAt IS NOT NULL`).get().at;

// What the answers say about the sources and the checker: per source the owner's answers (not those a Help me run
// recommended: that would be a model judging the net), and the checker's verdicts.
export function factCheckStats() {
  const bySource = {};
  for (const r of db.prepare(`SELECT COALESCE(source, 'none') AS source, answer, COUNT(*) AS n FROM fact_checks WHERE answer IS NOT NULL AND answer != 'unknown' AND assisted = 0 AND decidedBy IS NULL GROUP BY 1, 2`).all()) {
    (bySource[r.source] ??= { true: 0, false: 0, other: 0 })[r.answer] = r.n;
  }
  const worker = { confirmed: 0, refuted: 0, undecidable: 0 };
  for (const r of db.prepare(`SELECT verdict, COUNT(*) AS n FROM fact_checks WHERE verdict IS NOT NULL GROUP BY 1`).all()) worker[r.verdict] = r.n;
  const states = Object.fromEntries(db.prepare(`SELECT state, COUNT(*) AS n FROM fact_checks GROUP BY 1`).all().map((r) => [r.state, r.n]));
  return { states, bySource, worker };
}

// The checks settled since `since`, newest first (the orbit's Knowledge station): the fact as it stood, who decided and
// how, the source the research named, the correction's words. A check closed because its fact went has no answer.
export function readSettledChecks(since, limit = 30) {
  return db.prepare(`SELECT fc.id, fc.decidedBy, fc.answer, fc.verdict, fc.reason, fc.evidence, COALESCE(fc.answeredAt, fc.checkedAt) AS at,
      COALESCE(m.name, substr(m.content, 1, 300)) AS fact, m.source, c.content AS correction
    FROM fact_checks fc LEFT JOIN memories m ON m.id = fc.fact LEFT JOIN memories c ON c.id = fc.correction
    WHERE fc.state = 'done' AND fc.answer IS NOT NULL AND COALESCE(fc.answeredAt, fc.checkedAt) >= ?
    ORDER BY at DESC LIMIT ?`).all(since, limit);
}

// Where the questions stand (assistant/factChecks.js questionsOverview): for the owner (an important one no source
// decides), waiting for research and the one being researched (one at a time; withChecker, both, for the phone's app),
// the one on the deck, what was settled today, and by whom all time.
export function factQuestionCounts(dayStartIso) {
  const n = (sql, ...a) => db.prepare(sql).get(...a).n;
  return {
    forOwner: n(`SELECT COUNT(*) AS n FROM fact_checks WHERE state = 'ask'`),
    withChecker: n(`SELECT COUNT(*) AS n FROM fact_checks WHERE state IN ('queued', 'checking')`),
    queued: n(`SELECT COUNT(*) AS n FROM fact_checks WHERE state = 'queued'`),
    checking: n(`SELECT COUNT(*) AS n FROM fact_checks WHERE state = 'checking'`),
    asked: n(`SELECT COUNT(*) AS n FROM fact_checks WHERE state = 'asked'`),
    settledToday: n(`SELECT COUNT(*) AS n FROM fact_checks WHERE state = 'done' AND COALESCE(answeredAt, checkedAt) >= ?`, dayStartIso),
    byKepler: n(`SELECT COUNT(*) AS n FROM fact_checks WHERE decidedBy = 'kepler'`),
    byOwner: n(`SELECT COUNT(*) AS n FROM fact_checks WHERE answeredAt IS NOT NULL AND decidedBy IS NULL`),
  };
}
