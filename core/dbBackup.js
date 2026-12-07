// core/dbBackup.js — the daily copy of data/kepler.db.
// better-sqlite3's online backup on the main connection, a few pages a step: the loop runs on between the steps, and what
// the main connection writes meanwhile goes into the copy too (a write of another connection would start it over). Into
// data/backups/kepler-YYYY-MM-DD.db (the owner's local day), the newest KEEP kept. Written as .part and renamed once whole: a
// copy an exit cut off is never taken for one, and the next run clears it. When: background.js db-backup (core/daily.js).
import fs from "node:fs";
import path from "node:path";
import defaultDb from "./db/connection.js";
import { formatLocalIsoDate } from "./localTime.js";
import { renameOverAsync } from "./renameOver.js";

const KEEP = 3;
// Measured on a database of ~160 MB: 10 pages a step held the loop ~30 ms at most and the whole copy took ~5 s; 100
// pages a step held it ~90 ms and was no faster.
const STEP_PAGES = 10;
const COPY = /^kepler-\d{4}-\d{2}-\d{2}\.db$/;
const CUT_OFF = /^kepler-\d{4}-\d{2}-\d{2}\.db\.part/; // its -journal too

const mb = (bytes) => `${(bytes / 1048576).toFixed(0)} MB`;

// The share of the file that is free pages: a copy carries them too (background.js lets it wait while they are many).
export const freeShare = (db = defaultDb) => db.pragma("freelist_count", { simple: true }) / Math.max(1, db.pragma("page_count", { simple: true }));

// `db`, `dir`, `day`: a test's own.
export async function backupDb({ db = defaultDb, dir = path.resolve("data", "backups"), day = formatLocalIsoDate() } = {}) {
  await fs.promises.mkdir(dir, { recursive: true });
  for (const f of await fs.promises.readdir(dir)) if (CUT_OFF.test(f)) await fs.promises.rm(path.join(dir, f));
  const file = path.join(dir, `kepler-${day}.db`), part = `${file}.part`;
  const t0 = Date.now();
  await db.backup(part, { progress: () => STEP_PAGES });
  await renameOverAsync(part, file);
  const ms = Date.now() - t0;
  const { size } = await fs.promises.stat(file);
  const copies = (await fs.promises.readdir(dir)).filter((f) => COPY.test(f)).sort();
  for (const f of copies.slice(0, -KEEP)) await fs.promises.rm(path.join(dir, f));
  console.log(`[db] backup ${path.basename(file)}: ${mb(size)} in ${(ms / 1000).toFixed(1)} s`);
  return { file, size, ms };
}
