// core/db/git.js — the Git station's sync, kept (git/sync.js): its events (30 days), the marks its last run left on
// branches, each repo's own switch and last run. Repos by path, lower-cased (Windows paths compare so).
import db from "./connection.js";
import "./schema.js";

const KEEP_DAYS = 30;
const key = (repo) => String(repo).replace(/\\/g, "/").toLowerCase();

export function addSyncEvents(events) {
  const ins = db.prepare(`INSERT INTO git_sync_events (runAt, repo, kind, branch, sha, detail) VALUES (@runAt, @repo, @kind, @branch, @sha, @detail)`);
  db.transaction(() => {
    for (const e of events) ins.run({ runAt: e.runAt, repo: key(e.repo), kind: e.kind, branch: e.branch ?? null, sha: e.sha ?? null, detail: e.detail ?? null });
    db.prepare(`DELETE FROM git_sync_events WHERE runAt < ?`).run(new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString());
  })();
}
// The newest events, of one repo or all; runs newest first.
export function syncEvents({ repo = null, limit = 200 } = {}) {
  return repo
    ? db.prepare(`SELECT * FROM git_sync_events WHERE repo = ? ORDER BY runAt DESC, id ASC LIMIT ?`).all(key(repo), limit)
    : db.prepare(`SELECT * FROM git_sync_events ORDER BY runAt DESC, id ASC LIMIT ?`).all(limit);
}
export const syncEvent = (id) => db.prepare(`SELECT * FROM git_sync_events WHERE id = ?`).get(id) ?? null;

// A run's marks replace the repo's last ones.
export function setBranchMarks(repo, marks, at) {
  db.transaction(() => {
    db.prepare(`DELETE FROM git_branch_marks WHERE repo = ?`).run(key(repo));
    const ins = db.prepare(`INSERT INTO git_branch_marks (repo, branch, kind, detail, at) VALUES (?, ?, ?, ?, ?)`);
    for (const m of marks) ins.run(key(repo), m.branch, m.kind, m.detail ?? null, at);
  })();
}
export const branchMarks = (repo) => db.prepare(`SELECT branch, kind, detail, at FROM git_branch_marks WHERE repo = ?`).all(key(repo));
export const clearBranchMark = (repo, branch) => db.prepare(`DELETE FROM git_branch_marks WHERE repo = ? AND branch = ?`).run(key(repo), branch);

const DEFAULT = { enabled: true, intervalMinutes: null, lastRunAt: null, lastState: null, lastNote: null };
export function repoSync(repo) {
  const row = db.prepare(`SELECT * FROM git_repo_sync WHERE repo = ?`).get(key(repo));
  return row ? { enabled: !!row.enabled, intervalMinutes: row.intervalMinutes, lastRunAt: row.lastRunAt, lastState: row.lastState, lastNote: row.lastNote } : { ...DEFAULT };
}
export function allRepoSync() {
  return new Map(db.prepare(`SELECT * FROM git_repo_sync`).all().map((r) => [r.repo, { enabled: !!r.enabled, intervalMinutes: r.intervalMinutes, lastRunAt: r.lastRunAt, lastState: r.lastState, lastNote: r.lastNote }]));
}
export function setRepoSync(repo, patch) {
  const next = { ...repoSync(repo), ...patch };
  db.prepare(`INSERT INTO git_repo_sync (repo, enabled, intervalMinutes, lastRunAt, lastState, lastNote) VALUES (@repo, @enabled, @intervalMinutes, @lastRunAt, @lastState, @lastNote)
    ON CONFLICT(repo) DO UPDATE SET enabled = excluded.enabled, intervalMinutes = excluded.intervalMinutes, lastRunAt = excluded.lastRunAt, lastState = excluded.lastState, lastNote = excluded.lastNote`)
    .run({ repo: key(repo), ...next, enabled: next.enabled ? 1 : 0 });
  return next;
}
export { key as repoKey };
