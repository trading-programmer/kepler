// The evenings — when, how long, what caught its eye, what it said — and what the owner pressed in the orbit: the
// assistant sees in its own time what gets used and what does not. The notebook itself is files (data/own-time).
export const SCHEMA = `
CREATE TABLE own_time_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger TEXT NOT NULL,          -- evening | now
  state TEXT NOT NULL,            -- running | done | stopped | failed | cut-off
  model TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  steps TEXT,                     -- JSON [{ s, act, what }]: what it read, searched, looked at, wrote
  said TEXT,                      -- its word to the owner; null: nothing it would bring up
  told_at TEXT,
  error TEXT
);
CREATE TABLE own_time_presses (at TEXT NOT NULL, area TEXT, label TEXT NOT NULL);
CREATE INDEX own_time_presses_at ON own_time_presses (at);`;

const KEEP_PRESSES_DAYS = 60, KEEP_STEPS = 200;

export function createStore(db) {
  const row = (r) => r && { id: r.id, trigger: r.trigger, state: r.state, model: r.model, startedAt: r.started_at, endedAt: r.ended_at,
    steps: r.steps ? JSON.parse(r.steps) : [], said: r.said, toldAt: r.told_at, error: r.error };
  const iso = (t = Date.now()) => new Date(t).toISOString();
  return {
    start: ({ trigger, model }) => Number(db.prepare("INSERT INTO own_time_runs (trigger, state, model, started_at) VALUES (?, 'running', ?, ?)").run(trigger, model, iso()).lastInsertRowid),
    end: (id, { state, steps = [], said = null, error = null }) =>
      db.prepare("UPDATE own_time_runs SET state = ?, ended_at = ?, steps = ?, said = ?, error = ? WHERE id = ?").run(state, iso(), JSON.stringify(steps.slice(-KEEP_STEPS)), said, error, id),
    told: (id) => db.prepare("UPDATE own_time_runs SET told_at = ? WHERE id = ?").run(iso(), id),
    get: (id) => row(db.prepare("SELECT * FROM own_time_runs WHERE id = ?").get(id)),
    list: (n = 60) => db.prepare("SELECT * FROM own_time_runs ORDER BY id DESC LIMIT ?").all(n).map(row),
    lastEvening: () => row(db.prepare("SELECT * FROM own_time_runs WHERE trigger = 'evening' ORDER BY id DESC LIMIT 1").get()),
    untold: () => db.prepare("SELECT * FROM own_time_runs WHERE trigger = 'evening' AND state = 'done' AND said IS NOT NULL AND told_at IS NULL ORDER BY id").all().map(row),
    // A run Kepler's last end cut off.
    cutOff: () => db.prepare("UPDATE own_time_runs SET state = 'cut-off', ended_at = ? WHERE state = 'running'").run(iso()).changes,
    remove: (id) => db.prepare("DELETE FROM own_time_runs WHERE id = ? AND state != 'running'").run(id).changes,
    pressed(items) {
      const put = db.prepare("INSERT INTO own_time_presses (at, area, label) VALUES (?, ?, ?)");
      for (const i of items) put.run(i.at, i.area, i.label);
      db.prepare("DELETE FROM own_time_presses WHERE at < ?").run(iso(Date.now() - KEEP_PRESSES_DAYS * 86_400_000));
      return items.length;
    },
    forgetPresses: () => db.prepare("DELETE FROM own_time_presses").run().changes,
    pressCount: () => db.prepare("SELECT COUNT(*) AS n FROM own_time_presses").get().n,
  };
}

// What the orbit page sends: presses with a time, a label and maybe the area they were in; anything else is dropped.
export function pressesOf(data, now = Date.now()) {
  const text = (v, n) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
  return (Array.isArray(data?.items) ? data.items : []).slice(0, 200).flatMap((i) => {
    const at = Date.parse(i?.at), label = text(i?.label, 60);
    return label && at > now - 86_400_000 && at <= now + 60_000 ? [{ at: new Date(at).toISOString(), area: text(i.area, 40) || null, label }] : [];
  });
}
