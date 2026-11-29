// core/db/connection.js — the SQLite handle (data/kepler.db; in memory under node --test).

import Database from "better-sqlite3";
import path from "path";

// Under `npm test` (node --test sets NODE_TEST_CONTEXT in its test processes)
// a test that imports a module using the store gets a throwaway in-memory
// database: the migrations must never run against the live file from a test.
const DB_FILE = process.env.NODE_TEST_CONTEXT ? ":memory:" : path.resolve("data/kepler.db");
const db = new Database(DB_FILE);
db.pragma("journal_mode = WAL");
db.pragma("synchronous = NORMAL");
// A checkpointed WAL shrinks back to this, so one peak transaction does not leave it large for good.
db.pragma("journal_size_limit = 33554432");
// SQLite's own page cache: 64 MB, not its 2 MB default. The pages the server reads all day stay in its own memory;
// under memory pressure the OS empties its file cache first, and every read would go to the disk.
db.pragma("cache_size = -65536");

export default db;
