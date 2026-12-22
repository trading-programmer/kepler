// brain/modules/onCall/store.js — the watchdog's own tables. Nothing in Kepler's schema knows them; with the plugin
// off they stay behind unused (README.md: how to drop them).

import db from "../../../core/db/connection.js";

db.exec(`
CREATE TABLE IF NOT EXISTS oncall_signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,             -- health: a number that stays calm | change: events with an id and a time
  scope TEXT,                     -- a free label the round writes ("eu prod"), never parsed
  specJson TEXT NOT NULL,         -- { source, measure } (signals.js)
  state TEXT NOT NULL,            -- active | broken | retired
  factor REAL NOT NULL DEFAULT 3, -- how far a value must leave its usual level; selection moves it
  why TEXT,
  originRound INTEGER,
  failures INTEGER NOT NULL DEFAULT 0,
  lastError TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS oncall_measurements (signal INTEGER NOT NULL, at TEXT NOT NULL, value REAL NOT NULL);
CREATE INDEX IF NOT EXISTS idx_oncall_measurements ON oncall_measurements(signal, at);
CREATE TABLE IF NOT EXISTS oncall_events (
  signal INTEGER NOT NULL, eventId TEXT NOT NULL, at TEXT, title TEXT, seenAt TEXT NOT NULL,
  roundId INTEGER,                -- the round that looked at it; 0: known before the signal watched (no round)
  PRIMARY KEY (signal, eventId)
);
CREATE INDEX IF NOT EXISTS idx_oncall_events_at ON oncall_events(at);
CREATE TABLE IF NOT EXISTS oncall_rounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,             -- survey | morning | change | outlier
  triggerJson TEXT NOT NULL,
  state TEXT NOT NULL,            -- running | quiet | held | kept | alerted | failed | unreached
  runId TEXT,
  verdictJson TEXT,
  cardId TEXT,
  answer TEXT,                    -- right | wrong | ok | ignore | other
  reason TEXT,
  createdAt TEXT NOT NULL,
  finishedAt TEXT,
  alertedAt TEXT,
  answeredAt TEXT,
  keptAt TEXT                     -- the answer kept as experience (alert.js keepAnswer); null while its store is owed
);
CREATE INDEX IF NOT EXISTS idx_oncall_rounds_state ON oncall_rounds(state);
CREATE INDEX IF NOT EXISTS idx_oncall_rounds_created ON oncall_rounds(createdAt);
CREATE TABLE IF NOT EXISTS oncall_meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS oncall_ignores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  roundId INTEGER,                -- the alert the owner answered with Ignore
  what TEXT NOT NULL,             -- what no round alerts on again: the alert's scope, title and message
  reason TEXT,                    -- the owner's own words
  until TEXT,                     -- null: for good
  createdAt TEXT NOT NULL,
  removedAt TEXT
);
`);

// How long the fact of an answer holds (alert.js): half a year, then the knowledge hygiene lets it go.
export const ANSWER_DAYS = 180;

const now = () => new Date().toISOString();
const setter = (table, fields) => (id, values) => {
  const keys = Object.keys(values);
  for (const k of keys) if (!fields.has(k)) throw new Error(`${table} has no field ${k}`);
  if (keys.length) db.prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run({ ...values, id });
};

// ---- meta ----
export const getMeta = (key) => { const r = db.prepare(`SELECT value FROM oncall_meta WHERE key = ?`).get(key); return r ? JSON.parse(r.value) : null; };
export const setMeta = (key, value) => db.prepare(`INSERT INTO oncall_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, JSON.stringify(value));

// ---- signals ----
const parseSignal = (r) => r && { ...r, spec: JSON.parse(r.specJson) };
export function insertSignal({ name, kind, scope = null, spec, why = null, originRound = null }) {
  return Number(db.prepare(`INSERT INTO oncall_signals (name, kind, scope, specJson, state, why, originRound, createdAt, updatedAt) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)`)
    .run(name, kind, scope, JSON.stringify(spec), why, originRound, now(), now()).lastInsertRowid);
}
const updateSignalRow = setter("oncall_signals", new Set(["name", "kind", "scope", "specJson", "state", "factor", "why", "failures", "lastError", "updatedAt"]));
export const updateSignal = (id, values) => updateSignalRow(id, { ...values, updatedAt: now() });
export const getSignal = (id) => parseSignal(db.prepare(`SELECT * FROM oncall_signals WHERE id = ?`).get(id));
export const readSignals = ({ state = null } = {}) => db.prepare(`SELECT * FROM oncall_signals WHERE (@state IS NULL OR state = @state) ORDER BY id`).all({ state }).map(parseSignal);

// ---- retention: the watcher's readings past what it judges by (a week), change events past what a round reads ----
export function pruneOld(now = Date.now()) {
  const before = (days) => new Date(now - days * 86_400_000).toISOString();
  return db.prepare(`DELETE FROM oncall_measurements WHERE at < ?`).run(before(30)).changes
    + db.prepare(`DELETE FROM oncall_events WHERE at < ?`).run(before(90)).changes;
}

// ---- measurements ----
// Every reading goes through here and bumps measurementsVersion: the overview reads the series again only then
// (overview.js). pruneOld takes readings past a month, never one of the week the overview shows.
let measurementsVersion = 0;
export const onCallMeasurementsVersion = () => measurementsVersion;
export const addMeasurement = (signal, at, value) => {
  db.prepare(`INSERT INTO oncall_measurements (signal, at, value) VALUES (?, ?, ?)`).run(signal, at, value);
  measurementsVersion++;
};
// A fix that changes what a signal reads (rounds.js applyPlan): its readings so far are no past of the new one.
export const dropMeasurements = (signal) => {
  db.prepare(`DELETE FROM oncall_measurements WHERE signal = ?`).run(signal);
  measurementsVersion++;
};
export const readHistory = (signal, since) => db.prepare(`SELECT value FROM oncall_measurements WHERE signal = ? AND at >= ? ORDER BY at`).all(signal, since).map((r) => r.value);
export const readSeries = (signal, since) => db.prepare(`SELECT at, value FROM oncall_measurements WHERE signal = ? AND at >= ? ORDER BY at`).all(signal, since);

// ---- change events ----
export const knownEventIds = (signal) => new Set(db.prepare(`SELECT eventId FROM oncall_events WHERE signal = ?`).all(signal).map((r) => r.eventId));
export function addEvents(signal, events, seenAt, roundId = null) {
  const ins = db.prepare(`INSERT OR IGNORE INTO oncall_events (signal, eventId, at, title, seenAt, roundId) VALUES (?, ?, ?, ?, ?, ?)`);
  db.transaction(() => { for (const e of events) ins.run(signal, String(e.id), e.at ?? seenAt, e.title ?? null, seenAt, roundId); })();
}
// Changes no round has looked at yet, settled since `settledBefore` (their own time), of signals still watched, with
// their signal's name.
export const readOpenEvents = (settledBefore) => db.prepare(`SELECT e.*, s.name AS signalName, s.scope FROM oncall_events e JOIN oncall_signals s ON s.id = e.signal
  WHERE e.roundId IS NULL AND e.at <= ? AND s.state = 'active' ORDER BY e.at`).all(settledBefore);
// The changes since `since` (their own time) with their signal's name, newest first; not those known before a signal watched.
export const readRecentEvents = (since) => db.prepare(`SELECT e.*, s.name AS signalName, s.scope FROM oncall_events e JOIN oncall_signals s ON s.id = e.signal
  WHERE e.at >= ? AND e.roundId IS NOT 0 ORDER BY e.at DESC`).all(since);
export const markEvents = (events, roundId) => {
  const up = db.prepare(`UPDATE oncall_events SET roundId = ? WHERE signal = ? AND eventId = ?`);
  db.transaction(() => { for (const e of events) up.run(roundId, e.signal, e.eventId); })();
};

// ---- rounds ----
// Every write to oncall_rounds goes through here and bumps roundsVersion: the overview reads its rounds again only then
// (overview.js).
let roundsVersion = 0;
export const onCallRoundsVersion = () => roundsVersion;
const parseRound = (r) => r && { ...r, trigger: JSON.parse(r.triggerJson), verdict: r.verdictJson ? JSON.parse(r.verdictJson) : null };
export function insertRound({ kind, trigger, runId }) {
  const id = Number(db.prepare(`INSERT INTO oncall_rounds (kind, triggerJson, state, runId, createdAt) VALUES (?, ?, 'running', ?, ?)`)
    .run(kind, JSON.stringify(trigger), runId, now()).lastInsertRowid);
  roundsVersion++;
  return id;
}
const updateRoundRow = setter("oncall_rounds", new Set(["state", "verdictJson", "cardId", "answer", "reason", "finishedAt", "alertedAt", "answeredAt", "keptAt"]));
export const updateRound = (id, values) => { updateRoundRow(id, values); roundsVersion++; };
export const getRound = (id) => parseRound(db.prepare(`SELECT * FROM oncall_rounds WHERE id = ?`).get(id));
// Only the filters given in the SQL, each kind of read its own statement: "(@state IS NULL OR state = @state)" keeps
// SQLite off the state index, a scan of every round's trigger and verdict JSON.
const roundReads = new Map();
export const readRounds = ({ state = null, kind = null, since = null, unanswered = false, limit = 50 } = {}) => {
  const where = [state !== null && "state = @state", kind !== null && "kind = @kind", since !== null && "createdAt >= @since", unanswered && "answer IS NULL"].filter(Boolean);
  const sql = `SELECT * FROM oncall_rounds${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT @limit`;
  if (!roundReads.has(sql)) roundReads.set(sql, db.prepare(sql));
  return roundReads.get(sql).all({ limit, ...(state !== null && { state }), ...(kind !== null && { kind }), ...(since !== null && { since }) }).map(parseRound);
};
// The alerts the watchdog raised: sent, or held in the mute window to be sent — not a round whose verdict said alert but
// was kept quiet as too unsure, and not one the owner answered as a false alarm. What may be cited to others as an alert.
export const raisedAlerts = ({ since, limit = 100 }) => readRounds({ since, limit })
  .filter((r) => (r.state === "alerted" || r.state === "held") && r.answer !== "wrong" && r.verdict?.alert && r.verdict.title);
// Answered before `answeredBefore` and not kept yet: their store failed.
export const readUnkeptAnswers = (answeredBefore) => db.prepare(`SELECT * FROM oncall_rounds WHERE answer IS NOT NULL AND keptAt IS NULL AND answeredAt < ? ORDER BY id`)
  .all(answeredBefore).map(parseRound);

// ---- ignores (the owner's Ignore on an alert: for good, or for some days or weeks) ----
export function addIgnore({ roundId = null, what, reason = null, until = null }) {
  return Number(db.prepare(`INSERT INTO oncall_ignores (roundId, what, reason, until, createdAt) VALUES (?, ?, ?, ?, ?)`).run(roundId, what, reason, until, now()).lastInsertRowid);
}
export const activeIgnores = (at = Date.now()) => db.prepare(`SELECT * FROM oncall_ignores WHERE removedAt IS NULL AND (until IS NULL OR until > ?) ORDER BY id`)
  .all(new Date(at).toISOString());
export const removeIgnore = (id) => db.prepare(`UPDATE oncall_ignores SET removedAt = ? WHERE id = ? AND removedAt IS NULL`).run(now(), id).changes > 0;
