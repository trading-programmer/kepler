// core/slowCalls.js: a synchronous call that held the loop is said with what it was and who called it — the SQL, the
// path, the program, never parameters or arguments; a fast one says nothing; taken back, nothing is wrapped any more.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { watchSlowCalls } from "../../core/slowCalls.js";

test("each slow call says what it was and who called it, without its parameters", () => {
  const said = [];
  const stop = watchSlowCalls({ slowMs: 0, warn: (m) => said.push(m) }); // every call counts as slow
  const file = path.join(os.tmpdir(), "kepler-slow-calls.txt");
  try {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE t (a TEXT)");
    db.prepare("INSERT INTO t (a) VALUES (?)").run("secret-value");
    const all = db.prepare("SELECT a FROM t").all();
    assert.deepEqual(all, [{ a: "secret-value" }]);
    const insertMany = db.transaction(function insertMany(xs) { for (const x of xs) db.prepare("INSERT INTO t (a) VALUES (?)").run(x); });
    insertMany(["b", "c"]);
    insertMany.immediate(["d"]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM t").get().n, 4);
    db.pragma("journal_mode");
    fs.writeFileSync(file, "x");
    assert.equal(existsSync(file), true, "a named import of node:fs is timed too");
    db.close();
  } finally {
    stop();
    fs.rmSync(file, { force: true });
  }
  const has = (re) => assert.ok(said.some((m) => re.test(m)), `none matches ${re}:\n${said.join("\n")}`);
  has(/^\[slow\] sqlite exec "CREATE TABLE t \(a TEXT\)" took \d+\.\d s on the event loop — /);
  has(/\[slow\] sqlite run "INSERT INTO t \(a\) VALUES \(\?\)"/);
  has(/\[slow\] sqlite all "SELECT a FROM t"/);
  has(/\[slow\] sqlite transaction insertMany/);
  has(/\[slow\] sqlite pragma journal_mode/);
  has(/\[slow\] fs\.writeFileSync .*kepler-slow-calls\.txt/);
  has(/\[slow\] fs\.existsSync .*kepler-slow-calls\.txt/);
  has(/— .*test\/core\/slowCalls\.test\.js:\d+\)/); // the caller, by its place in Kepler
  assert.ok(said.every((m) => !m.includes("secret-value")), "never a parameter");
  // Taken back: nothing is said any more.
  const n = said.length;
  new Database(":memory:").exec("SELECT 1");
  fs.existsSync(file);
  assert.equal(said.length, n);
});

test("a call under the threshold says nothing", () => {
  const said = [];
  const stop = watchSlowCalls({ slowMs: 60_000, warn: (m) => said.push(m) });
  try {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE t (a)");
    db.prepare("INSERT INTO t (a) VALUES (1)").run();
    fs.existsSync(os.tmpdir());
    db.close();
  } finally { stop(); }
  assert.deepEqual(said, []);
});
