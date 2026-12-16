// core/db/sessionMaps.js — the rounds' maps (assistant/sessionMap.js), by mapKey ("<sessionId>:<round>" or a range);
// one a month without a change goes.
import db from "./connection.js";
import "./schema.js";

const KEEP_DAYS = 30;

export function sessionMapOf(id) {
  const row = db.prepare(`SELECT * FROM session_maps WHERE sessionId = ?`).get(id);
  if (!row) return null;
  return { map: JSON.parse(row.map), cursor: row.cursorId || row.cursorAt ? { id: row.cursorId, at: row.cursorAt } : null, updatedAt: row.updatedAt };
}

export function saveSessionMap(id, { map, cursor }) {
  const at = new Date().toISOString();
  db.prepare(`INSERT INTO session_maps (sessionId, map, cursorId, cursorAt, updatedAt) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(sessionId) DO UPDATE SET map = excluded.map, cursorId = excluded.cursorId, cursorAt = excluded.cursorAt, updatedAt = excluded.updatedAt`)
    .run(id, JSON.stringify(map), cursor?.id ?? null, cursor?.at ?? null, at);
  db.prepare(`DELETE FROM session_maps WHERE updatedAt < ?`).run(new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString());
}

export function dropSessionMap(id) {
  db.prepare(`DELETE FROM session_maps WHERE sessionId = ?`).run(id);
}
