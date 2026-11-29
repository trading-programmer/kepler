// core/dbMaintenance.js — the database kept compact and its planner informed: without it, the space deletes free stays
// in the file and the query planner has no statistics. A smaller file is less for the OS to keep in memory.
//
// At each start, before anything else uses the database: switched once to auto_vacuum = INCREMENTAL (that takes one
// VACUUM — up to a minute or so on a large database, once), the free pages given back when they are more than a tenth of the file,
// the planner's statistics written where they are missing (ANALYZE, bounded per table) and kept fresh (PRAGMA optimize).
// While Kepler runs, the checkpoint worker gives free pages back on its own connection (core/dbCheckpointWorker.js).
import defaultDb from "./db/connection.js";

const INCREMENTAL = 2;
export const FREE_SHARE = 0.1;

export function maintainDb({ db = defaultDb, log = console, now = Date.now } = {}) {
  if (db.memory) return null;
  const size = db.pragma("page_size", { simple: true });
  const pages = () => db.pragma("page_count", { simple: true });
  const free = () => db.pragma("freelist_count", { simple: true });
  const mb = (p) => `${((p * size) / 1048576).toFixed(0)} MB`;
  const t0 = now(), before = pages(), freeBefore = free();
  let did = "nothing to give back";
  try {
    if (db.pragma("auto_vacuum", { simple: true }) !== INCREMENTAL) {
      log.log(`[db] switching to incremental auto-vacuum: one VACUUM of ${mb(before)} (${mb(freeBefore)} free) — this start takes longer, once`);
      db.pragma("auto_vacuum = INCREMENTAL");
      db.exec("VACUUM");
      db.pragma("wal_checkpoint(TRUNCATE)"); // VACUUM wrote the whole file into the WAL
      did = "vacuumed";
    } else if (freeBefore > before * FREE_SHARE) {
      db.pragma("incremental_vacuum");
      did = "free pages given back";
    }
  } catch (e) {
    // Another process's open read (a session's knowledge MCP server) keeps VACUUM from finishing: the next start tries again.
    log.warn(`[db] maintenance skipped: ${e.message}`);
  }
  db.pragma("analysis_limit = 1000");
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_stat1'").get()) db.exec("ANALYZE");
  else db.pragma("optimize");
  const after = pages();
  log.log(`[db] ${did}: ${mb(before)} → ${mb(after)} (free ${mb(free())}) in ${((now() - t0) / 1000).toFixed(1)} s`);
  return { did, before: before * size, after: after * size };
}
