// core/db/holodeck.js — the Holodeck's holograms (assistant/holodeck/): the last ones kept, each whole as it ended.
import db from "./connection.js";
import "./schema.js";

const KEEP = 50;
export function saveHologram(h) {
  db.prepare(`INSERT INTO holograms (id, subject, createdAt, data) VALUES (@id, @subject, @createdAt, @data)
    ON CONFLICT(id) DO UPDATE SET data = excluded.data`).run({ id: h.id, subject: h.subject, createdAt: h.createdAt, data: JSON.stringify(h) });
  db.prepare(`DELETE FROM holograms WHERE id NOT IN (SELECT id FROM holograms ORDER BY createdAt DESC LIMIT ${KEEP})`).run();
}
export function readHologram(id) {
  const row = db.prepare(`SELECT data FROM holograms WHERE id = ?`).get(id);
  return row ? JSON.parse(row.data) : null;
}
// → whether there was one.
export const deleteHologram = (id) => db.prepare(`DELETE FROM holograms WHERE id = ?`).run(id).changes > 0;
// For a list: what the widget shows of each, and its lines for the parts it has as it stands (index.js).
export const listHolograms = (limit = 12) => db.prepare(`
  SELECT id, subject, createdAt,
    json_extract(data, '$.title') AS title,
    COALESCE(json_extract(data, '$.lensUsed'), json_extract(data, '$.lens')) AS lens,
    json_extract(data, '$.status') AS status,
    json_extract(data, '$.lines') AS lines
  FROM holograms ORDER BY createdAt DESC LIMIT ?`).all(limit);
