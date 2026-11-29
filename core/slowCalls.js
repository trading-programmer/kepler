// core/slowCalls.js — which synchronous call held the event loop. core/loopWatch.js says the loop stood in a native call, and only what ran after it; this times each
// synchronous native call on the main thread — SQLite (better-sqlite3's statements, exec, pragma, transactions), the
// file system's *Sync functions, the sync child processes — and says one that took SLOW_MS or more: what (the SQL, the
// path, the program — never parameters or arguments), how long, and which of Kepler's code called it. Two clock reads a
// call; the stack is read only for a slow one.
//   Installed on import: server.js imports it right after the log levels, before core/db.js runs its migrations — ES
// imports are evaluated in order, before server.js's body. Not under node --test: a test installs its own.
import fs from "node:fs";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const SLOW_MS = 1000;
const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\\/g, "/");
const FS_CALLS = ["readFileSync", "writeFileSync", "appendFileSync", "readdirSync", "statSync", "lstatSync", "existsSync", "renameSync",
  "mkdirSync", "rmSync", "unlinkSync", "copyFileSync", "openSync", "readSync", "writeSync", "fsyncSync"];
const CHILD_CALLS = ["execFileSync", "execSync", "spawnSync"];

const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };

// Kepler's frames that made the call, nearest first — three; this file's, Node's and the libraries' left out.
function callers() {
  const out = [];
  for (const line of String(new Error().stack).split("\n").slice(1)) {
    const m = /at (?:(.+?) \()?(.+?):(\d+):\d+\)?$/.exec(line.trim());
    if (!m) continue;
    const file = m[2].replace(/^file:\/\/\//, "").replace(/\\/g, "/");
    if (file.endsWith("core/slowCalls.js") || file.startsWith("node:") || file.includes("/node_modules/")) continue;
    out.push(`${m[1] ?? "(anonymous)"} (${file.startsWith(ROOT) ? file.slice(ROOT.length) : file}:${m[3]})`);
    if (out.length === 3) break;
  }
  return out.join(" ← ") || "no frame of Kepler's";
}

// Wraps the calls; returns what takes them back (a test's).
export function watchSlowCalls({ slowMs = SLOW_MS, warn = (m) => console.warn(m) } = {}) {
  const restore = [];
  const timed = (label, run) => {
    const t0 = performance.now();
    try { return run(); } finally {
      const ms = performance.now() - t0;
      if (ms >= slowMs) warn(`[slow] ${label()} took ${(ms / 1000).toFixed(1)} s on the event loop — ${callers()}`);
    }
  };
  const wrap = (obj, name, label) => {
    const orig = obj[name];
    if (typeof orig !== "function") return;
    obj[name] = function (...args) { return timed(() => label(this, args), () => orig.apply(this, args)); };
    restore.push(() => { obj[name] = orig; });
  };

  // SQLite: a statement's run, get and all (by its SQL), exec and pragma, and a transaction as a whole (its COMMIT, and a
  // checkpoint it may run, are in no statement).
  const probe = new Database(":memory:");
  const Statement = Object.getPrototypeOf(probe.prepare("SELECT 1"));
  probe.close();
  for (const m of ["run", "get", "all"]) wrap(Statement, m, (s) => `sqlite ${m} "${clip(s.source, 140)}"`);
  wrap(Database.prototype, "exec", (_, [sql]) => `sqlite exec "${clip(sql, 140)}"`);
  wrap(Database.prototype, "pragma", (_, [p]) => `sqlite pragma ${clip(p, 80)}`);
  const transaction = Database.prototype.transaction;
  Database.prototype.transaction = function (fn) {
    const tx = transaction.call(this, fn);
    const timedTx = (variant) => function (...args) { return timed(() => `sqlite transaction ${fn.name || "(anonymous)"}`, () => variant.apply(this, args)); };
    const out = timedTx(tx);
    for (const v of ["default", "deferred", "immediate", "exclusive"]) out[v] = timedTx(tx[v]);
    out.database = tx.database;
    return out;
  };
  restore.push(() => { Database.prototype.transaction = transaction; });

  // The file system: by its path (a descriptor by its number). Named ES imports of node:fs follow (syncBuiltinESMExports).
  for (const name of FS_CALLS) wrap(fs, name, (_, [p]) => `fs.${name} ${typeof p === "number" ? `fd ${p}` : clip(String(p), 160)}`);
  // Sync child processes: by the program alone — an argument may carry a secret.
  for (const name of CHILD_CALLS) wrap(childProcess, name, (_, [cmd]) => `${name} ${clip(String(cmd).split(/\s/)[0], 120)}`);
  syncBuiltinESMExports();

  return () => { for (const r of restore.reverse()) r(); syncBuiltinESMExports(); };
}

if (!process.env.NODE_TEST_CONTEXT) watchSlowCalls();
