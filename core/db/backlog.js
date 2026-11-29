// core/db/backlog.js — Kepler's own backlog: epics and stories per board (assistant/localBacklog.js).

import db from "./connection.js";
import "./schema.js";
import { getMeta, setMeta } from "./meta.js";

const itemOf = (r) => r && ({
  id: r.id, epic: r.epic, horizon: r.horizon, kind: r.kind ?? null, size: r.size ?? null, status: r.status,
  title: r.title, desc: r.description, assignee: r.assignee ?? null, repo: r.repo ?? null, link: r.link ?? null, order: r.ord,
  createdAt: r.createdAt, updatedAt: r.updatedAt, doneAt: r.doneAt ?? null,
});

const epicsStmt = db.prepare(`SELECT key, name, ord FROM backlog_epics WHERE board = ? ORDER BY ord, key`);
const itemsStmt = db.prepare(`SELECT * FROM backlog_items WHERE board = ? ORDER BY ord, id`);
export function readBacklogBoard(board) {
  return {
    epics: epicsStmt.all(board).map((e) => ({ key: e.key, name: e.name, order: e.ord })),
    items: itemsStmt.all(board).map(itemOf),
  };
}

const epicStmt = db.prepare(`SELECT key, name, ord FROM backlog_epics WHERE board = ? AND key = ?`);
export const getBacklogEpic = (board, key) => epicStmt.get(board, key) ?? null;

const maxEpicOrdStmt = db.prepare(`SELECT COALESCE(MAX(ord), 0) AS m FROM backlog_epics WHERE board = ?`);
const insertEpicStmt = db.prepare(`INSERT INTO backlog_epics (board, key, name, ord, createdAt) VALUES (?, ?, ?, ?, ?)`);
export function insertBacklogEpic(board, key, name) {
  insertEpicStmt.run(board, key, name, maxEpicOrdStmt.get(board).m + 1, new Date().toISOString());
}

const updateEpicStmt = db.prepare(`UPDATE backlog_epics SET name = COALESCE(@name, name), ord = COALESCE(@ord, ord) WHERE board = @board AND key = @key`);
export function updateBacklogEpic(board, key, { name = null, ord = null }) {
  return updateEpicStmt.run({ board, key, name, ord }).changes;
}

const epicItemCountStmt = db.prepare(`SELECT COUNT(*) AS n FROM backlog_items WHERE board = ? AND epic = ?`);
export const backlogEpicItemCount = (board, key) => epicItemCountStmt.get(board, key).n;
const deleteEpicStmt = db.prepare(`DELETE FROM backlog_epics WHERE board = ? AND key = ?`);
export const deleteBacklogEpic = (board, key) => deleteEpicStmt.run(board, key).changes;

const itemStmt = db.prepare(`SELECT * FROM backlog_items WHERE board = ? AND id = ?`);
export const getBacklogItem = (board, id) => itemOf(itemStmt.get(board, id)) ?? null;

// A story's id: its epic's next number, EPIC-01, EPIC-02, … skipping any id already taken; a deleted one is never
// reused. Its Jira story, if it has one, is its link — never its id.
const idTakenStmt = db.prepare(`SELECT 1 FROM backlog_items WHERE board = ? AND id = ?`);
const maxItemOrdStmt = db.prepare(`SELECT COALESCE(MAX(ord), 0) AS m FROM backlog_items WHERE board = ?`);
const insertItemStmt = db.prepare(`
  INSERT INTO backlog_items (board, id, epic, title, description, horizon, kind, size, status, assignee, repo, link, ord, src, createdAt, updatedAt)
  VALUES (@board, @id, @epic, @title, @desc, @horizon, @kind, @size, 'open', @assignee, @repo, @link, @ord, @src, @now, @now)
`);
const counterKey = (board, epic) => `backlog:${board}:${epic}:last`;
export const insertBacklogItem = db.transaction((board, { epic, title, desc, horizon, kind, size, assignee, repo, link, src }) => {
  let id, n = Number(getMeta(counterKey(board, epic)) ?? 0);
  do { n++; id = `${epic}-${String(n).padStart(2, "0")}`; } while (idTakenStmt.get(board, id));
  setMeta(counterKey(board, epic), String(n));
  insertItemStmt.run({
    board, id, epic, title, desc: desc ?? "", horizon, kind: kind ?? null, size: size ?? null, assignee: assignee ?? null, repo: repo ?? null, link: link ?? null,
    ord: maxItemOrdStmt.get(board).m + 1, src: src ? JSON.stringify(src) : null, now: new Date().toISOString(),
  });
  return id;
});

const FIELDS = { epic: "epic", title: "title", desc: "description", horizon: "horizon", kind: "kind", size: "size", status: "status", assignee: "assignee", repo: "repo", link: "link", order: "ord" };
export function updateBacklogItem(board, id, patch) {
  const sets = [], values = { board, id, now: new Date().toISOString() };
  for (const [k, col] of Object.entries(FIELDS)) {
    if (!Object.hasOwn(patch, k)) continue;
    sets.push(`${col} = @${col}`);
    values[col] = patch[k];
  }
  // Done keeps the day it was done: an edit that sends the status along does not move it.
  if (Object.hasOwn(patch, "status")) sets.push(`doneAt = CASE WHEN @status != 'done' THEN NULL WHEN status = 'done' THEN doneAt ELSE @now END`);
  if (!sets.length) return 0;
  return db.prepare(`UPDATE backlog_items SET ${sets.join(", ")}, updatedAt = @now WHERE board = @board AND id = @id`).run(values).changes;
}

const deleteItemStmt = db.prepare(`DELETE FROM backlog_items WHERE board = ? AND id = ?`);
export const deleteBacklogItem = (board, id) => deleteItemStmt.run(board, id).changes;
