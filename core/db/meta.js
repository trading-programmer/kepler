// core/db/meta.js — the key/value store (watermarks, small state).

import db from "./connection.js";
import "./schema.js";

// ######################## KV META (generic watermark store) ########################

const getMetaStmt = db.prepare(`SELECT value FROM kv_meta WHERE key = ?`);
const setMetaStmt = db.prepare(`
  INSERT INTO kv_meta (key, value, updatedAt) VALUES (?, ?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt
`);

export function getMeta(key) {
  const row = getMetaStmt.get(key);
  return row ? row.value : null;
}

const listMetaKeysStmt = db.prepare(`SELECT key FROM kv_meta WHERE key LIKE ? || '%'`);
export function listMetaKeys(prefix) {
  return listMetaKeysStmt.all(prefix).map(r => r.key);
}

const deleteMetaStmt = db.prepare(`DELETE FROM kv_meta WHERE key = ?`);
export const deleteMeta = (key) => deleteMetaStmt.run(key).changes;

export function setMeta(key, value) {
  setMetaStmt.run(key, value == null ? null : String(value), new Date().toISOString());
}
