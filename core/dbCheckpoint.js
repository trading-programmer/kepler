// core/dbCheckpoint.js — the WAL checkpoints of data/kepler.db, off the event loop. SQLite checkpoints on the connection
// that commits, once its WAL holds 1000 pages: it copies them into the database and syncs both files, on the main thread —
// up to seconds a commit while the disk is busy. A worker thread (dbCheckpointWorker.js) with
// its own connection checkpoints instead (PASSIVE: it never waits on a reader or a writer); the main connection's own
// checkpoint is switched off only while a worker is up and answering. One failing, gone or silent: the main connection
// checkpoints again at once, and a new worker is started after a while. A checkpoint cut off is safe — the WAL stays the
// truth until a later one copies it. One under way when Kepler exits runs to its end first (native code): short while
// the worker keeps the WAL small, seconds right after a burst like the atlas's write.
import { Worker } from "node:worker_threads";
import defaultDb from "./db/connection.js";

const EVERY_MS = 10_000;
const STALE_MS = 5 * 60_000;
const RETRY_MS = 60_000;
const RETRY_MAX_MS = 30 * 60_000;
const AUTO_PAGES = 1000; // SQLite's default wal_autocheckpoint
const SLOW_MS = 1000;
// A slow round worth a line: one that copied many pages. A slow one of a page or two is the disk stalling under the
// machine's memory pressure — nothing the checkpoint does.
const SLOW_LOG_PAGES = 1000;
const WORKER = new URL("./dbCheckpointWorker.js", import.meta.url);

const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;

// `ready`: the first worker is up and the main connection's checkpoint off. `stop`: the main connection checkpoints
// again, and no new worker comes. `workerUrl`, `retryMs`: a test's own.
export function watchCheckpoints({ db = defaultDb, file = db.name, everyMs = EVERY_MS, staleMs = STALE_MS, retryMs = RETRY_MS, workerUrl = WORKER, warn = (m) => console.warn(m) } = {}) {
  if (db.memory) throw new Error("an in-memory database has no WAL to checkpoint");
  // lastExit: the last worker's termination, what `stop` waits for when no worker is up (its file is open until then).
  let stopped = false, endCurrent = null, retryTimer = null, nextRetry = retryMs, lastExit = null, started;
  const ready = new Promise((resolve) => { started = resolve; });

  function spawn() {
    retryTimer = null;
    // execArgv []: the server's own flags (a test's --import of its setup) are nothing the worker needs.
    const worker = new Worker(workerUrl, { workerData: { file, everyMs }, execArgv: [] });
    worker.unref();
    // heardAt: null until the worker is up — silence counts from `ready`, not from the spawn: else a worker slow to come
    // up would be judged silent and its `ready` then ignored.
    const run = { heardAt: null, off: false, ended: false };
    const end = (why) => {
      if (run.ended) return null;
      run.ended = true;
      clearInterval(check);
      if (run.off) db.pragma(`wal_autocheckpoint = ${AUTO_PAGES}`);
      if (endCurrent === end) endCurrent = null;
      // A worker that failed once (a scanner holding the file, a sleep it was judged silent across) is no reason to
      // checkpoint on the main thread until the next start of Kepler.
      if (why && !stopped) {
        warn(`[db] the checkpoint worker ${why}: SQLite checkpoints on the main thread again — a new worker in ${secs(nextRetry)}`);
        retryTimer = setTimeout(spawn, nextRetry);
        retryTimer.unref();
        nextRetry = Math.min(nextRetry * 2, RETRY_MAX_MS);
      }
      lastExit = worker.terminate();
      return lastExit;
    };
    endCurrent = end;
    worker.on("message", (m) => {
      if (run.ended) return;
      run.heardAt = Date.now();
      if (m.kind === "ready") { db.pragma("wal_autocheckpoint = 0"); run.off = true; started(); }
      else if (m.kind === "checkpoint") {
        // A finished round, not a `ready`, is health: a worker that comes up and fails each time (a full disk) waits
        // longer each time instead of a warning a minute.
        if (!m.busy) nextRetry = retryMs;
        if (m.ms >= SLOW_MS && m.log >= SLOW_LOG_PAGES) warn(`[db] a checkpoint took ${secs(m.ms)} in its worker, not on the loop (the WAL held ${m.log} pages)`);
      }
      // Free pages given back on the worker's connection (core/dbMaintenance.js), or why not this round.
      else if (m.kind === "vacuum") {
        if (m.error) warn(`[db] giving free pages back failed in the worker: ${m.error}`);
        else console.log(`[db] gave ${m.freedMb.toFixed(0)} MB of free pages back in the worker (${secs(m.ms)})`);
      }
    });
    worker.on("error", (e) => end(`failed: ${e.message}`));
    worker.on("exit", (code) => end(`stopped (exit ${code})`));
    // No judgement on a turn the check itself came late: after a stall of the loop (or a sleep) the worker's answers
    // wait behind it, and the check could run before them — a worker that answers every 50 ms would be ended as silent.
    const checkEvery = Math.min(staleMs, 60_000);
    let checkedAt = Date.now();
    const check = setInterval(() => {
      const now = Date.now(), late = now - checkedAt - checkEvery;
      checkedAt = now;
      if (run.heardAt === null) return;
      if (late > Math.min(checkEvery, 1000)) { run.heardAt = now; return; }
      if (now - run.heardAt > staleMs) end(`answered nothing for ${secs(staleMs)}`);
    }, checkEvery);
    check.unref();
  }

  spawn();
  return { ready, stop: () => { stopped = true; clearTimeout(retryTimer); return endCurrent?.(null) ?? lastExit; } };
}
