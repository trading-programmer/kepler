// core/db/research.js — the orbit's research (assistant/research.js): the last ones kept, each whole as it ended.
import db from "./connection.js";
import "./schema.js";

const KEEP = 20;
export function saveResearch(r) {
  db.prepare(`INSERT INTO research (id, q, createdAt, data) VALUES (@id, @q, @createdAt, @data)
    ON CONFLICT(id) DO UPDATE SET data = excluded.data`).run({ id: r.id, q: r.q, createdAt: r.at, data: JSON.stringify(r) });
  db.prepare(`DELETE FROM research WHERE id NOT IN (SELECT id FROM research ORDER BY createdAt DESC LIMIT ${KEEP})`).run();
}
export function readResearch(id) {
  const row = db.prepare(`SELECT data FROM research WHERE id = ?`).get(id);
  return row ? JSON.parse(row.data) : null;
}
export const listResearch = (limit = KEEP) => db.prepare(`SELECT id, q, createdAt AS at FROM research ORDER BY createdAt DESC LIMIT ?`).all(limit);
