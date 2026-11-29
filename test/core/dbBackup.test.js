// The daily copy of the database (core/dbBackup.js): until 2026-11-17 there was none — a .bak from May and one from
// September. An online backup a few pages a step, the newest three kept, a copy cut off never taken for a whole one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { backupDb } from "../../core/dbBackup.js";

function source(rows) {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE facts (id INTEGER PRIMARY KEY, content TEXT)`);
  const ins = db.prepare(`INSERT INTO facts (content) VALUES (?)`);
  for (let i = 0; i < rows; i++) ins.run(`fact ${i} ${"x".repeat(200)}`);
  return db;
}

test("the day's copy is whole, named by the day, and its steps let the loop run", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "db-backup-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = source(2000); // ~120 pages: several steps
  let ticks = 0;
  const timer = setInterval(() => ticks++, 0);
  const { file, size } = await backupDb({ db, dir, day: "2026-11-17" });
  clearInterval(timer);
  assert.equal(file, path.join(dir, "kepler-2026-11-17.db"));
  assert.equal(size, fs.statSync(file).size);
  assert.ok(ticks > 0, "the loop ran between the steps");
  const copy = new Database(file, { readonly: true });
  assert.equal(copy.prepare(`SELECT COUNT(*) AS n FROM facts`).get().n, 2000);
  copy.close();
  assert.deepEqual(fs.readdirSync(dir), ["kepler-2026-11-17.db"]);
});

test("the newest three are kept; a copy an exit cut off is cleared", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "db-backup-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const day of ["2026-11-12", "2026-11-13", "2026-11-14", "2026-11-16"]) fs.writeFileSync(path.join(dir, `kepler-${day}.db`), "old");
  fs.writeFileSync(path.join(dir, "kepler-2026-11-16.db.part"), "cut off");
  fs.writeFileSync(path.join(dir, "notes.txt"), "not a backup");
  await backupDb({ db: source(10), dir, day: "2026-11-17" });
  assert.deepEqual(fs.readdirSync(dir).sort(), ["kepler-2026-11-14.db", "kepler-2026-11-16.db", "kepler-2026-11-17.db", "notes.txt"]);
});
