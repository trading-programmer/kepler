// core/db/timeline.js — the timelines beside sessions (assistant/sessionAside.js), by the session's id; one a month
// without a new entry goes.
import db from "./connection.js";
import "./schema.js";

const KEEP_DAYS = 30;

export function timelineOf(sessionId) {
  const head = db.prepare(`SELECT * FROM session_timelines WHERE sessionId = ?`).get(sessionId);
  if (!head) return null;
  const entries = db.prepare(`SELECT id, at, item, kind, title, detail, message FROM session_timeline_entries WHERE sessionId = ? ORDER BY id`).all(sessionId);
  return { goal: head.goal ?? "", now: head.now ?? "", cursor: head.cursorId || head.cursorAt ? { id: head.cursorId, at: head.cursorAt } : null, entries };
}

// What a read of the session added: the new head and cursor, its entries after the ones before.
export function addToTimeline(sessionId, { goal, now, cursor, entries }) {
  const at = new Date().toISOString();
  db.transaction(() => {
    db.prepare(`INSERT INTO session_timelines (sessionId, goal, now, cursorId, cursorAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(sessionId) DO UPDATE SET goal = excluded.goal, now = excluded.now, cursorId = excluded.cursorId, cursorAt = excluded.cursorAt, updatedAt = excluded.updatedAt`)
      .run(sessionId, goal ?? null, now ?? null, cursor?.id ?? null, cursor?.at ?? null, at);
    const ins = db.prepare(`INSERT INTO session_timeline_entries (sessionId, at, item, kind, title, detail, message) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const e of entries) ins.run(sessionId, e.at, e.item ?? null, e.kind, e.title, e.detail || null, e.message || null);
    const old = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString();
    db.prepare(`DELETE FROM session_timeline_entries WHERE sessionId IN (SELECT sessionId FROM session_timelines WHERE updatedAt < ?)`).run(old);
    db.prepare(`DELETE FROM session_timelines WHERE updatedAt < ?`).run(old);
  })();
}
