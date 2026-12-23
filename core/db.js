// core/db.js — the SQLite store (data/kepler.db). One single writer (Node is single-threaded,
// better-sqlite3 is sync); WAL keeps reads cheap. The handle lives in core/db/connection.js, every
// table and migration in core/db/schema.js, the reads and writes per area in core/db/<area>.js.
// Import from here. Config and one-off state files (config.json, profiles.json, memory.json,
// gitActivity.state.json) stay JSON — human-editable or rewritten whole.

import db from "./db/connection.js";
import "./db/schema.js";
export * from "./db/util.js";
export * from "./db/atlas.js";
export * from "./db/audit.js";
export * from "./db/backlog.js";
export * from "./db/brain.js";
export * from "./db/runs.js";
export * from "./db/factChecks.js";
export * from "./db/holodeck.js";
export * from "./db/keplers.js";
export * from "./db/knowledge.js";
export * from "./db/meta.js";
export * from "./db/personal.js";
export * from "./db/research.js";
export * from "./db/retention.js";
export * from "./db/teams.js";
export * from "./db/usage.js";
export * from "./db/work.js";

export default db;
