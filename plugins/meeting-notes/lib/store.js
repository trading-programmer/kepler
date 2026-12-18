// The meetings: one row each, from the recording to the notes. The audio lives in a folder until it is transcribed;
// the transcript until its days are up; the notes stay.
export const SCHEMA = `
CREATE TABLE meeting_notes_meetings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  event_id TEXT,              -- the calendar event it ran in, if any
  attendees TEXT,             -- JSON array of names, from that event
  trigger TEXT NOT NULL,      -- 'manual', or the app whose microphone use offered it
  started_at TEXT NOT NULL,
  ended_at TEXT,
  state TEXT NOT NULL,        -- recording | transcribing | writing | waiting | done | failed
  error TEXT,
  audio_dir TEXT,             -- while the audio is kept
  audio TEXT,                 -- JSON: the recorder's account (seconds and device per track)
  language TEXT,
  transcript TEXT,            -- JSON [{ at, who, text }]; null once its days are up
  notes TEXT,                 -- JSON { summary, decisions, actions, questions }
  facts INTEGER NOT NULL DEFAULT 0,
  timings TEXT,               -- JSON { transcribeMs, writeMs }
  done_at TEXT
);
CREATE INDEX meeting_notes_meetings_started ON meeting_notes_meetings(started_at);
CREATE INDEX meeting_notes_meetings_state ON meeting_notes_meetings(state);
`;
// The cards the owner pinned while the assistant followed the meeting live: JSON [{ kind, title, points, result, source, at }].
export const SCHEMA_PINS = "ALTER TABLE meeting_notes_meetings ADD COLUMN pins TEXT";

const json = (s) => (s ? JSON.parse(s) : null);
const COLS = { title: "title", eventId: "event_id", attendees: "attendees", trigger: "trigger", startedAt: "started_at", endedAt: "ended_at", state: "state",
  error: "error", audioDir: "audio_dir", audio: "audio", language: "language", transcript: "transcript", notes: "notes", facts: "facts", timings: "timings", doneAt: "done_at", pins: "pins" };
const JSON_COLS = new Set(["attendees", "audio", "transcript", "notes", "timings", "pins"]);

function rowOf(r) {
  if (!r) return null;
  return {
    id: r.id, title: r.title, eventId: r.event_id, attendees: json(r.attendees) ?? [], trigger: r.trigger, startedAt: r.started_at, endedAt: r.ended_at,
    state: r.state, error: r.error, audioDir: r.audio_dir, audio: json(r.audio), language: r.language, transcript: json(r.transcript), notes: json(r.notes),
    facts: r.facts, timings: json(r.timings), doneAt: r.done_at, pins: json(r.pins) ?? [],
  };
}

export function createStore(db) {
  const insert = db.prepare(`INSERT INTO meeting_notes_meetings (title, event_id, attendees, trigger, started_at, state, audio_dir)
    VALUES (@title, @eventId, @attendees, @trigger, @startedAt, 'recording', @audioDir)`);
  const one = db.prepare("SELECT * FROM meeting_notes_meetings WHERE id = ?");
  // The list without the transcripts (they are the bulk).
  const recent = db.prepare(`SELECT id, title, event_id, attendees, trigger, started_at, ended_at, state, error, audio_dir, audio, language, NULL AS transcript,
    notes, facts, timings, done_at, transcript IS NOT NULL AS has_transcript FROM meeting_notes_meetings ORDER BY started_at DESC LIMIT ?`);
  const inStates = db.prepare("SELECT * FROM meeting_notes_meetings WHERE state IN (SELECT value FROM json_each(?)) ORDER BY started_at");
  const doneSince = db.prepare("SELECT * FROM meeting_notes_meetings WHERE state = 'done' AND done_at > ? ORDER BY done_at");
  const prune = db.prepare("UPDATE meeting_notes_meetings SET transcript = NULL WHERE transcript IS NOT NULL AND started_at < ?");
  const del = db.prepare("DELETE FROM meeting_notes_meetings WHERE id = ?");
  return {
    create: (m) => Number(insert.run({ ...m, eventId: m.eventId ?? null, attendees: JSON.stringify(m.attendees ?? []) }).lastInsertRowid),
    get: (id) => rowOf(one.get(id)),
    list: (limit = 50) => recent.all(limit).map((r) => ({ ...rowOf(r), hasTranscript: !!r.has_transcript })),
    inStates: (states) => inStates.all(JSON.stringify(states)).map(rowOf),
    doneSince: (iso) => doneSince.all(iso).map(rowOf),
    update(id, patch) {
      const keys = Object.keys(patch).filter((k) => COLS[k]);
      if (!keys.length) return;
      const vals = Object.fromEntries(keys.map((k) => [k, JSON_COLS.has(k) && patch[k] != null ? JSON.stringify(patch[k]) : patch[k]]));
      db.prepare(`UPDATE meeting_notes_meetings SET ${keys.map((k) => `${COLS[k]} = @${k}`).join(", ")} WHERE id = @id`).run({ ...vals, id });
    },
    pruneTranscripts: (beforeIso) => prune.run(beforeIso).changes,
    remove: (id) => del.run(id).changes,
  };
}
