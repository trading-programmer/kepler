// core/dbCheckpoint.js: the WAL checkpoints in a worker thread, off the event loop — a checkpoint on the committing main
// connection held the loop 0.5–1.7 s a commit while the disk was busy. A file database: a WAL needs one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { watchCheckpoints } from "../../core/dbCheckpoint.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(ok, ms) {
  const end = Date.now() + ms;
  while (!ok()) { if (Date.now() > end) throw new Error("not in time"); await wait(20); }
}
function walDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-ckpt-"));
  const file = path.join(dir, "j.db");
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.exec("CREATE TABLE t (x TEXT)");
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { db, file };
}
const autoPages = (db) => db.pragma("wal_autocheckpoint", { simple: true });

test("the worker copies the WAL into the database; the main connection checkpoints no more", async (t) => {
  const { db, file } = walDb(t);
  db.pragma("wal_checkpoint(TRUNCATE)");
  const before = fs.statSync(file).size;
  const watch = watchCheckpoints({ db, everyMs: 50 });
  await watch.ready;
  assert.equal(autoPages(db), 0, "the main connection's own checkpoint is off");
  // ~2 MB in the WAL: under the 1000 pages SQLite would checkpoint at, so only the worker can move them.
  const ins = db.prepare("INSERT INTO t VALUES (?)");
  db.transaction(() => { for (let i = 0; i < 500; i++) ins.run("x".repeat(4000)); })();
  await until(() => fs.statSync(file).size > before + 1_000_000, 5000);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM t").get().n, 500);
  await watch.stop(); // before the file goes: the worker holds it open
});

test("a worker that answers nothing gives the main connection its own checkpoint back", async (t) => {
  const { db } = walDb(t);
  const said = [];
  // Silence counts from `ready`, not from the spawn: a worker slow to come up was judged silent, its `ready` then ignored.
  const watch = watchCheckpoints({ db, everyMs: 60_000, staleMs: 200, retryMs: 60_000, warn: (m) => said.push(m) });
  await watch.ready;
  assert.equal(autoPages(db), 0);
  await until(() => said.length, 3000);
  assert.equal(autoPages(db), 1000);
  assert.match(said[0], /^\[db\] the checkpoint worker answered nothing for/);
  await watch.stop();
});

test("a worker that dies after it came up: the main connection checkpoints again, until a new one is up", async (t) => {
  const { db } = walDb(t);
  const said = [];
  const autos = [];
  const watch = watchCheckpoints({ db, workerUrl: new URL("../fixtures/checkpointWorkerThatDies.js", import.meta.url), retryMs: 200, warn: (m) => { said.push(m); autos.push(autoPages(db)); } });
  await watch.ready;
  assert.equal(autoPages(db), 0);
  await until(() => said.length >= 2, 5000);
  await watch.stop();
  assert.match(said[0], /^\[db\] the checkpoint worker stopped \(exit 1\): SQLite checkpoints on the main thread again — a new worker in 0\.2 s$/);
  // Its `ready` is no sign of health: one that never finishes a checkpoint waits longer each time, not a warning a minute.
  assert.match(said[1], /a new worker in 0\.4 s$/);
  assert.deepEqual(autos.slice(0, 2), [1000, 1000], "back to SQLite's own each time the worker went");
  assert.equal(autoPages(db), 1000);
});

test("a stalled main thread is no silence of the worker: its answers wait behind the stall", async (t) => {
  const { db } = walDb(t);
  const said = [];
  const watch = watchCheckpoints({ db, everyMs: 50, staleMs: 300, warn: (m) => said.push(m) });
  await watch.ready;
  // Where the atlas's write resumes (setImmediate): there the check ran before the worker's queued answers.
  await new Promise((resolve) => setImmediate(() => { const end = Date.now() + 800; while (Date.now() < end) { /* the loop held */ } resolve(); }));
  await wait(300);
  assert.deepEqual(said, []);
  assert.equal(autoPages(db), 0);
  await watch.stop();
});

test("a worker that cannot open the database never switches the main connection's checkpoint off", async (t) => {
  const { db } = walDb(t);
  const said = [];
  const watch = watchCheckpoints({ db, file: path.join(os.tmpdir(), "no-such-kepler.db"), everyMs: 50, retryMs: 60_000, warn: (m) => said.push(m) });
  await until(() => said.length, 5000);
  assert.equal(autoPages(db), 1000);
  assert.match(said[0], /^\[db\] the checkpoint worker failed: /);
  await watch.stop();
});

test("stopped, the main connection checkpoints again, without a word", async (t) => {
  const { db } = walDb(t);
  const said = [];
  const watch = watchCheckpoints({ db, everyMs: 50, warn: (m) => said.push(m) });
  await watch.ready;
  assert.equal(autoPages(db), 0);
  await watch.stop();
  assert.equal(autoPages(db), 1000);
  await wait(100);
  assert.deepEqual(said, []);
});

test("an in-memory database has no WAL to hand to a worker", () => {
  const db = new Database(":memory:");
  assert.throws(() => watchCheckpoints({ db }), /in-memory/);
  db.close();
});
