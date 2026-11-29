// The worker of core/dbCheckpoint.js: its own connection to the database and PASSIVE checkpoints every `everyMs`, each
// round reported (the main thread takes a silent worker for a gone one). PASSIVE copies what no reader still needs and
// waits on no lock, so the main connection reads and writes on meanwhile; a pass that finds nothing new returns at once.
import { workerData, parentPort } from "node:worker_threads";
import Database from "better-sqlite3";

const { file, everyMs } = workerData;
const MAX_PASSES = 10;
// Free pages back (core/dbMaintenance.js: the atlas frees tens of MB a run) once they are more than a tenth of the file,
// a step of VACUUM_STEP pages at a time — each step a short write the main connection waits on, not one long one —,
// looked at every VACUUM_EVERY_MS; PRAGMA optimize once a day. Between two steps a pause (VACUUM_PAUSE_MS): back to back,
// the main connection's writes would not get the lock within its 5 s busy timeout ("database is locked") — large steps can
// take seconds each under memory pressure.
const VACUUM_EVERY_MS = 60 * 60_000, VACUUM_STEP = 500, VACUUM_MAX_STEPS = 200, VACUUM_PAUSE_MS = 200, OPTIMIZE_EVERY_MS = 24 * 60 * 60_000;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const db = new Database(file, { fileMustExist: true });
if (db.pragma("journal_mode", { simple: true }) !== "wal") throw new Error(`${file} is not in WAL mode`);
// A checkpoint syncs the WAL before it and the database after it by the checkpointing connection's own setting: as the
// main connection's (core/db/connection.js). The WAL's 32 MB limit is the main connection's: the writer truncates it.
db.pragma("synchronous = NORMAL");

parentPort.postMessage({ kind: "ready" });
setInterval(async () => {
  if (db.pragma("auto_vacuum", { simple: true }) !== 2) return; // not switched yet (core/dbMaintenance.js at the next start)
  const page = db.pragma("page_size", { simple: true }), pagesBefore = db.pragma("page_count", { simple: true });
  if (db.pragma("freelist_count", { simple: true }) <= pagesBefore * 0.1) return;
  const t0 = Date.now();
  let steps = 0;
  // A step that finds the database locked longer than the busy timeout ends this round, not the worker.
  try {
    while (db.pragma("freelist_count", { simple: true }) > 0 && steps < VACUUM_MAX_STEPS) {
      if (steps) await pause(VACUUM_PAUSE_MS);
      db.pragma(`incremental_vacuum(${VACUUM_STEP})`);
      steps++;
    }
  } catch (e) { parentPort.postMessage({ kind: "vacuum", error: e.message }); return; }
  parentPort.postMessage({ kind: "vacuum", freedMb: ((pagesBefore - db.pragma("page_count", { simple: true })) * page) / 1048576, ms: Date.now() - t0 });
}, VACUUM_EVERY_MS).unref();
setInterval(() => { try { db.pragma("optimize"); } catch (e) { parentPort.postMessage({ kind: "vacuum", error: `optimize: ${e.message}` }); } }, OPTIMIZE_EVERY_MS).unref();
setInterval(() => {
  const t0 = Date.now();
  // Again until a pass finds nothing new — the main thread wrote nothing meanwhile — at most MAX_PASSES: the WAL starts
  // over only at a write that finds it all copied, and one pass with the main thread writing on misses that each time, so
  // the WAL would keep growing. `log` is the WAL's length as a pass
  // began, so an unchanged one is a pass with nothing new.
  let log = -1, busy = 0, passes = 0;
  while (passes < MAX_PASSES) {
    passes++;
    const [r] = db.pragma("wal_checkpoint(PASSIVE)");
    busy = r.busy;
    if (r.busy || r.log === log) break;
    log = r.log;
  }
  parentPort.postMessage({ kind: "checkpoint", busy, log, passes, ms: Date.now() - t0 });
}, everyMs);
