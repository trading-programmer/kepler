// The database kept compact (core/dbMaintenance.js) on a real file: switched once to incremental auto-vacuum with one
// VACUUM, later free pages given back when they pass a tenth of the file, the planner's statistics written; an
// in-memory database is left alone. And the embeddings come back typed (core/db/util.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { maintainDb } from "../../core/dbMaintenance.js";
import { packEmbedding, unpackEmbedding } from "../../core/db/util.js";

const quiet = { log() {}, warn() {} };
function fill(db, rows) {
  db.exec("CREATE TABLE IF NOT EXISTS t (id INTEGER PRIMARY KEY, body TEXT); CREATE INDEX IF NOT EXISTS t_body ON t(body)");
  const ins = db.prepare("INSERT INTO t (body) VALUES (?)");
  db.transaction(() => { for (let i = 0; i < rows; i++) ins.run(`row ${i} `.repeat(40)); })();
}

test("the first start vacuums into incremental mode; later ones give free pages back past a tenth; statistics written", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "dbm-")), "j.db");
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  fill(db, 4000);
  db.exec("DELETE FROM t WHERE id % 2 = 0");
  const before = db.pragma("page_count", { simple: true });
  assert.ok(db.pragma("freelist_count", { simple: true }) > 0);
  const r = maintainDb({ db, log: quiet });
  assert.equal(r.did, "vacuumed");
  assert.equal(db.pragma("auto_vacuum", { simple: true }), 2);
  assert.ok(db.pragma("page_count", { simple: true }) < before, "the file got smaller");
  assert.equal(db.pragma("freelist_count", { simple: true }), 0);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_stat1'").get(), "ANALYZE ran");
  db.exec("DELETE FROM t WHERE id > 1000"); // a range: whole pages free (a row here and there frees none)
  assert.equal(maintainDb({ db, log: quiet }).did, "free pages given back");
  assert.equal(db.pragma("freelist_count", { simple: true }), 0);
  assert.equal(maintainDb({ db, log: quiet }).did, "nothing to give back");
  db.close();
  assert.equal(maintainDb({ db: new Database(":memory:"), log: quiet }), null);
});

test("an embedding comes back as a Float32Array of its own, the same values", () => {
  const v = [0.25, -1.5, 3.125];
  const buf = packEmbedding(v);
  const back = unpackEmbedding(buf);
  assert.ok(back instanceof Float32Array);
  assert.deepEqual([...back], v);
  buf.fill(0);
  assert.deepEqual([...back], v, "not the buffer's memory");
});
