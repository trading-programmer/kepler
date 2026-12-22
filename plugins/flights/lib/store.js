// The plugin's tables: the searches the owner set up, every run of one, and each run's price per date pair. Kept until
// the search is deleted — its history is what tells a cheap price from a usual one.

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS flights_searches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  origin TEXT NOT NULL,
  destination TEXT NOT NULL,
  round_trip INTEGER NOT NULL,
  outbound_dates TEXT NOT NULL,
  return_dates TEXT NOT NULL,
  adults INTEGER NOT NULL,
  nonstop INTEGER NOT NULL,
  carry_on INTEGER NOT NULL,
  times TEXT NOT NULL,
  alert INTEGER NOT NULL,
  alert_percent INTEGER NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  basis_at TEXT NOT NULL,
  last_try_at TEXT,
  last_ok_at TEXT,
  last_error TEXT,
  alerted_price REAL,
  ended_at TEXT
);
CREATE TABLE IF NOT EXISTS flights_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  search_id INTEGER NOT NULL,
  at TEXT NOT NULL,
  best_price REAL,
  currency TEXT,
  pairs INTEGER NOT NULL,
  failed INTEGER NOT NULL,
  ignored TEXT,
  source TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS flights_runs_search ON flights_runs(search_id, at);
CREATE TABLE IF NOT EXISTS flights_quotes (
  run_id INTEGER NOT NULL,
  search_id INTEGER NOT NULL,
  outbound_date TEXT NOT NULL,
  return_date TEXT,
  price REAL,
  currency TEXT,
  detail TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS flights_quotes_run ON flights_quotes(run_id);
`;

// Failed fetches in a row (lib/plan.js isDue): the more, the longer until the next try.
export const SCHEMA_FAILURES = "ALTER TABLE flights_searches ADD COLUMN failures INTEGER NOT NULL DEFAULT 0;";

const json = (s, dflt) => (s ? JSON.parse(s) : dflt);

const searchOfRow = (r) => r && {
  id: r.id, origin: r.origin, destination: r.destination, roundTrip: !!r.round_trip,
  outboundDates: json(r.outbound_dates, []), returnDates: json(r.return_dates, []), adults: r.adults,
  nonstop: !!r.nonstop, carryOn: !!r.carry_on, times: json(r.times, []), alert: !!r.alert, alertPercent: r.alert_percent,
  paused: !!r.paused, createdAt: r.created_at, updatedAt: r.updated_at, basisAt: r.basis_at, lastTryAt: r.last_try_at,
  lastOkAt: r.last_ok_at, lastError: r.last_error, alertedPrice: r.alerted_price, endedAt: r.ended_at, failures: r.failures,
};
const runOfRow = (r) => r && {
  id: r.id, searchId: r.search_id, at: r.at, bestPrice: r.best_price, currency: r.currency, pairs: r.pairs, failed: r.failed,
  ignored: json(r.ignored, []), source: r.source, error: r.error,
};
const quoteOfRow = (r) => ({
  out: r.outbound_date, ret: r.return_date, price: r.price, currency: r.currency, ...json(r.detail, {}), error: r.error,
});

export function createStore(db) {
  const fields = (s) => [s.origin, s.destination, s.roundTrip ? 1 : 0, JSON.stringify(s.outboundDates), JSON.stringify(s.returnDates), s.adults,
    s.nonstop ? 1 : 0, s.carryOn ? 1 : 0, JSON.stringify(s.times), s.alert ? 1 : 0, s.alertPercent];
  const COLS = "origin, destination, round_trip, outbound_dates, return_dates, adults, nonstop, carry_on, times, alert, alert_percent";

  return {
    searches: () => db.prepare("SELECT * FROM flights_searches ORDER BY ended_at IS NOT NULL, id").all().map(searchOfRow),
    search: (id) => searchOfRow(db.prepare("SELECT * FROM flights_searches WHERE id = ?").get(id)),
    insert(s, at) {
      return Number(db.prepare(`INSERT INTO flights_searches (${COLS}, created_at, updated_at, basis_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(...fields(s), at, at, at).lastInsertRowid);
    },
    // reshaped: what is searched changed — the alert's history starts again and an ended search runs again.
    update(id, s, at, { reshaped }) {
      db.prepare(`UPDATE flights_searches SET ${COLS.split(", ").map((c) => `${c} = ?`).join(", ")}, updated_at = ?${reshaped ? ", basis_at = ?, alerted_price = NULL, ended_at = NULL, last_ok_at = NULL, last_try_at = NULL, last_error = NULL, failures = 0" : ""} WHERE id = ?`)
        .run(...fields(s), at, ...(reshaped ? [at] : []), id);
    },
    setPaused: (id, paused) => db.prepare("UPDATE flights_searches SET paused = ? WHERE id = ?").run(paused ? 1 : 0, id).changes,
    remove: (id) => db.transaction(() => {
      db.prepare("DELETE FROM flights_quotes WHERE search_id = ?").run(id);
      db.prepare("DELETE FROM flights_runs WHERE search_id = ?").run(id);
      return db.prepare("DELETE FROM flights_searches WHERE id = ?").run(id).changes;
    })(),
    end: (id, at) => db.prepare("UPDATE flights_searches SET ended_at = ? WHERE id = ?").run(at, id),
    tried: (id, at) => db.prepare("UPDATE flights_searches SET last_try_at = ? WHERE id = ?").run(at, id),
    // asked: the source was reached for (a missing Python never gets that far, and is no reason to wait longer).
    failed: (id, error, { asked }) => db.prepare("UPDATE flights_searches SET last_error = ?, failures = failures + ? WHERE id = ?").run(error, asked ? 1 : 0, id),
    setAlerted: (id, price) => db.prepare("UPDATE flights_searches SET alerted_price = ? WHERE id = ?").run(price, id),

    // One run that got answers, and its quotes, at once: the search's latest good one. (A run that got none is only its
    // last_error: a missing Python would otherwise add a row an hour.)
    record(id, run, quotes) {
      return db.transaction(() => {
        const runId = Number(db.prepare("INSERT INTO flights_runs (search_id, at, best_price, currency, pairs, failed, ignored, source, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .run(id, run.at, run.bestPrice, run.currency, run.pairs, run.failed, JSON.stringify(run.ignored ?? []), run.source, run.error).lastInsertRowid);
        const add = db.prepare("INSERT INTO flights_quotes (run_id, search_id, outbound_date, return_date, price, currency, detail, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
        for (const q of quotes) {
          const detail = q.ok && q.price !== null ? JSON.stringify({ outbound: q.outbound, inbound: q.inbound, url: q.url }) : null;
          add.run(runId, id, q.out, q.ret, q.ok ? q.price : null, q.currency ?? null, detail, q.ok ? null : q.error);
        }
        db.prepare("UPDATE flights_searches SET last_ok_at = ?, last_error = ?, failures = 0 WHERE id = ?").run(run.at, run.error, id);
        return runId;
      })();
    },
    runs: (id) => db.prepare("SELECT * FROM flights_runs WHERE search_id = ? ORDER BY at, id").all(id).map(runOfRow),
    latestRun: (id) => runOfRow(db.prepare("SELECT * FROM flights_runs WHERE search_id = ? ORDER BY at DESC, id DESC LIMIT 1").get(id)),
    previousPriced: (id, runId) => runOfRow(db.prepare("SELECT * FROM flights_runs WHERE search_id = ? AND best_price IS NOT NULL AND id < ? ORDER BY id DESC LIMIT 1").get(id, runId)),
    quotes: (runId) => db.prepare("SELECT * FROM flights_quotes WHERE run_id = ? ORDER BY outbound_date, return_date").all(runId).map(quoteOfRow),
    // The priced runs up to this one, itself included, that its price may be held against: since what is searched last
    // changed, in the same currency, and with an answer for every date pair this one has one for. A run that missed a pair
    // may have missed the cheapest: its best would lift the usual price and make a normal one look like a deal. (A pair
    // that fails in every run rules out none.)
    comparable: (id, sinceIso, currency, runId) => db.prepare(`SELECT r.id, r.best_price AS price FROM flights_runs r
      WHERE r.search_id = ? AND r.at >= ? AND r.currency = ? AND r.best_price IS NOT NULL AND r.id <= ? AND NOT EXISTS (
        SELECT 1 FROM flights_quotes q WHERE q.run_id = ? AND q.error IS NULL AND NOT EXISTS (
          SELECT 1 FROM flights_quotes p WHERE p.run_id = r.id AND p.outbound_date = q.outbound_date AND p.return_date IS q.return_date AND p.error IS NULL))
      ORDER BY r.id`).all(id, sinceIso, currency, runId, runId),
    // The fewest date pairs a run has missed since what is searched last changed.
    fewestFailed: (id, sinceIso) => db.prepare("SELECT MIN(failed) n FROM flights_runs WHERE search_id = ? AND at >= ?").get(id, sinceIso).n,
  };
}
