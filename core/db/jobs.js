// core/db/jobs.js — the jobs Kepler follows in sessions for the owner (assistant/operator.js): running until their real
// end, then done, failed or cut off with the report the owner got. Ended ones go after a month.
import db from "./connection.js";
import "./schema.js";

const KEEP_DAYS = 30;

export function insertJob({ sessionKey, sessionId = null, session = null, kind, title, task = null, repo = null, cwd = null, sentId = null, origin = "pc" }) {
  db.prepare("DELETE FROM session_jobs WHERE state != 'running' AND endedAt < ?").run(new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString());
  const info = db.prepare(`INSERT INTO session_jobs (sessionKey, sessionId, session, kind, title, task, repo, cwd, sentId, origin, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(sessionKey, sessionId, session, kind, title, task, repo, cwd, sentId, origin, new Date().toISOString());
  return Number(info.lastInsertRowid);
}

export const runningJobs = () => db.prepare("SELECT * FROM session_jobs WHERE state = 'running' ORDER BY id").all();

// The session it runs in, as it becomes known (its transcript's id) or changes (a new key after a re-attach).
export function setJobSession(id, { sessionKey, sessionId }) {
  db.prepare("UPDATE session_jobs SET sessionKey = COALESCE(?, sessionKey), sessionId = COALESCE(?, sessionId) WHERE id = ?").run(sessionKey ?? null, sessionId ?? null, id);
}

export function endJob(id, { state, report }) {
  db.prepare("UPDATE session_jobs SET state = ?, endedAt = ?, report = ? WHERE id = ? AND state = 'running'").run(state, new Date().toISOString(), report, id);
}

// The report of one that ended, written once it is known (a cut-off job's last words come from its transcript later).
export function setJobReport(id, report) {
  db.prepare("UPDATE session_jobs SET report = ? WHERE id = ?").run(report, id);
}

// The running ones and those ended since then, oldest first.
export const jobsSince = (iso) => db.prepare("SELECT * FROM session_jobs WHERE state = 'running' OR endedAt >= ? ORDER BY createdAt, id").all(iso);
