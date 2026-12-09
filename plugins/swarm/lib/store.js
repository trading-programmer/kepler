// The swarm's tables: what this instance shared (and revoked) per circle, what waits for the owner's OK, every event it
// signed, the facts it looked at and left out, the lessons other instances shared (public, or the team's), their
// reactions, the model's verdicts on which topics are public technology (and their category), what the relays carry
// (the catalog), and the owner's own hand in it: votes, authors muted, lessons taken into the net. The lessons are kept
// apart from the owner's knowledge net: they are others' words, found by knowledge_search in sections of their own
// (mcp/knowledgeTools.mjs swarmSection).
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS swarm_shared (
  memory_id INTEGER NOT NULL, circle TEXT NOT NULL, event_id TEXT NOT NULL, d TEXT NOT NULL, lesson TEXT NOT NULL,
  topics TEXT NOT NULL, shared_at TEXT NOT NULL, relays INTEGER NOT NULL DEFAULT 0, revoked_at TEXT,
  PRIMARY KEY (memory_id, circle)
);
CREATE TABLE IF NOT EXISTS swarm_skipped (
  memory_id INTEGER NOT NULL, circle TEXT NOT NULL, reason TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (memory_id, circle)
);
CREATE TABLE IF NOT EXISTS swarm_lessons (
  event_id TEXT PRIMARY KEY, circle TEXT NOT NULL, pubkey TEXT NOT NULL, d TEXT NOT NULL, content TEXT NOT NULL,
  topics TEXT NOT NULL, version TEXT, created_at INTEGER NOT NULL, received_at TEXT NOT NULL, up INTEGER NOT NULL DEFAULT 0,
  down INTEGER NOT NULL DEFAULT 0, embedding BLOB, UNIQUE (circle, pubkey, d)
);
CREATE INDEX IF NOT EXISTS idx_swarm_lessons_unembedded ON swarm_lessons(received_at) WHERE embedding IS NULL;
CREATE TABLE IF NOT EXISTS swarm_reactions (
  target_id TEXT NOT NULL, pubkey TEXT NOT NULL, value INTEGER NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (target_id, pubkey)
);
CREATE TABLE IF NOT EXISTS swarm_topics (tag TEXT PRIMARY KEY, public INTEGER NOT NULL, judged_at TEXT NOT NULL);
`;
// Version 2: the circles came before any release; version 1's tables (no circle) are made again, empty.
export const RESHAPE_V2 = `
DROP TABLE IF EXISTS swarm_shared; DROP TABLE IF EXISTS swarm_skipped; DROP TABLE IF EXISTS swarm_lessons;
DROP TABLE IF EXISTS swarm_reactions; DROP TABLE IF EXISTS swarm_topics;
${SCHEMA}`;
// Version 3: the station — a topic's category, the topics a fact was left out on, the catalog, votes, muted authors,
// lessons taken into the net.
export const STATION_V3 = `
ALTER TABLE swarm_topics ADD COLUMN category TEXT;
ALTER TABLE swarm_skipped ADD COLUMN topics TEXT;
CREATE TABLE IF NOT EXISTS swarm_catalog (
  circle TEXT NOT NULL, tag TEXT NOT NULL, lessons INTEGER NOT NULL, authors INTEGER NOT NULL, last_at INTEGER NOT NULL,
  sample TEXT, seen_at TEXT NOT NULL, PRIMARY KEY (circle, tag)
);
CREATE TABLE IF NOT EXISTS swarm_votes (event_id TEXT PRIMARY KEY, value INTEGER NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS swarm_muted (pubkey TEXT PRIMARY KEY, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS swarm_taken (event_id TEXT PRIMARY KEY, memory_id INTEGER, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS swarm_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;
// Version 4: the inbox counts each author's lessons — by their key, not a scan per row.
export const AUTHOR_INDEX_V4 = `CREATE INDEX IF NOT EXISTS idx_swarm_lessons_pubkey ON swarm_lessons(pubkey);`;
// Version 5: the public technologies a fact is about, read from its words (lib/share.js classifyFacts) — kept per fact,
// an empty list for one about none, so each fact is read once.
export const TEXT_TOPICS_V5 = `CREATE TABLE IF NOT EXISTS swarm_fact_topics (memory_id INTEGER PRIMARY KEY, topics TEXT NOT NULL, at TEXT NOT NULL);`;
// Version 6: the owner's OK before anything is signed. swarm_pending: a lesson as it would be signed (its text, every
// tag, its circle) with the second judge's verdict, waiting; once approved, the event signed for it (event_id) and the
// last error. swarm_events: every event ever signed for a fact — "sending" until a relay confirmed it, then "sent" — so
// a lesson not confirmed goes out again as the same event, and a revocation names them all (swarm_shared keeps one per
// fact and circle). The events sent before are taken over (their raw event was not kept).
export const PENDING_V6 = `
CREATE TABLE IF NOT EXISTS swarm_pending (
  memory_id INTEGER NOT NULL, circle TEXT NOT NULL, content TEXT NOT NULL, tags TEXT NOT NULL, judge TEXT, queued_at TEXT NOT NULL,
  event_id TEXT, error TEXT, PRIMARY KEY (memory_id, circle)
);
CREATE TABLE IF NOT EXISTS swarm_events (
  event_id TEXT PRIMARY KEY, memory_id INTEGER NOT NULL, circle TEXT NOT NULL, d TEXT NOT NULL, raw TEXT, state TEXT NOT NULL,
  signed_at TEXT NOT NULL, sent_at TEXT, relays INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_swarm_events_fact ON swarm_events(memory_id, circle);
INSERT OR IGNORE INTO swarm_events (event_id, memory_id, circle, d, raw, state, signed_at, sent_at, relays)
  SELECT event_id, memory_id, circle, d, NULL, 'sent', shared_at, shared_at, relays FROM swarm_shared;
`;

const MAX_LESSONS = 20_000;
// A JSON column; a row from before the column was written (NULL) is the empty value. A broken one throws.
const json = (s, empty) => (s == null ? empty : JSON.parse(s));

export function createStore(db) {
  const iso = () => new Date().toISOString();
  let textVersion = 0;
  const recount = db.prepare(`UPDATE swarm_lessons SET
    up = (SELECT COUNT(*) FROM swarm_reactions WHERE target_id = @id AND value = 1),
    down = (SELECT COUNT(*) FROM swarm_reactions WHERE target_id = @id AND value = -1) WHERE event_id = @id`);
  return {
    // ── what this instance shares ──
    handled: (memoryId, circle) => !!db.prepare(`SELECT 1 FROM swarm_shared WHERE memory_id = @m AND circle = @c
      UNION SELECT 1 FROM swarm_skipped WHERE memory_id = @m AND circle = @c
      UNION SELECT 1 FROM swarm_pending WHERE memory_id = @m AND circle = @c`).get({ m: memoryId, c: circle }),
    // A lesson a relay confirmed: its event kept (the earlier ones of the fact stay), the fact's row pointing at it, no
    // longer waiting.
    recordShared: ({ memoryId, circle, event, lesson, topics, relays }) => db.transaction(() => {
      const d = event.tags.find((t) => t[0] === "d")[1], at = iso();
      db.prepare(`INSERT INTO swarm_events (event_id, memory_id, circle, d, raw, state, signed_at, sent_at, relays) VALUES (?, ?, ?, ?, ?, 'sent', ?, ?, ?)
        ON CONFLICT (event_id) DO UPDATE SET state = 'sent', sent_at = excluded.sent_at, relays = excluded.relays`)
        .run(event.id, memoryId, circle, d, JSON.stringify(event), at, at, relays);
      db.prepare(`INSERT INTO swarm_shared (memory_id, circle, event_id, d, lesson, topics, shared_at, relays) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (memory_id, circle) DO UPDATE SET event_id = excluded.event_id, d = excluded.d, lesson = excluded.lesson, topics = excluded.topics,
          shared_at = excluded.shared_at, relays = excluded.relays, revoked_at = NULL`)
        .run(memoryId, circle, event.id, d, lesson, JSON.stringify(topics), at, relays);
      db.prepare("DELETE FROM swarm_pending WHERE memory_id = ? AND circle = ?").run(memoryId, circle);
    })(),
    // Every event ever signed for a fact in a circle, sent or still sending (what a revocation names).
    eventsOf: (memoryId, circle) => db.prepare("SELECT event_id, d, state FROM swarm_events WHERE memory_id = ? AND circle = ? ORDER BY signed_at").all(memoryId, circle),
    eventOne: (eventId) => db.prepare("SELECT * FROM swarm_events WHERE event_id = ?").get(eventId),

    // ── what waits for the owner's OK ──
    queue: ({ memoryId, circle, content, tags, judge }) => db.prepare(`INSERT INTO swarm_pending (memory_id, circle, content, tags, judge, queued_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(memoryId, circle, content, JSON.stringify(tags), judge ? JSON.stringify(judge) : null, iso()),
    // The waiting lessons, the oldest first, with the fact each came from (its words and source: shown on this machine only).
    pending: () => db.prepare(`SELECT p.*, m.content AS fact, m.source FROM swarm_pending p LEFT JOIN memories m ON m.id = p.memory_id
      ORDER BY p.queued_at, p.memory_id`).all(),
    pendingOne: (memoryId, circle) => db.prepare("SELECT * FROM swarm_pending WHERE memory_id = ? AND circle = ?").get(memoryId, circle),
    pendingCount: (circle = null) => db.prepare("SELECT COUNT(*) n FROM swarm_pending WHERE @c IS NULL OR circle = @c").get({ c: circle }).n,
    setPendingError: (memoryId, circle, error) => db.prepare("UPDATE swarm_pending SET error = ? WHERE memory_id = ? AND circle = ?").run(String(error).slice(0, 500), memoryId, circle),
    // Signed on the owner's OK: kept as "sending" before it goes out, the waiting lesson pointing at it.
    recordSending: ({ memoryId, circle, event }) => db.transaction(() => {
      db.prepare(`INSERT INTO swarm_events (event_id, memory_id, circle, d, raw, state, signed_at) VALUES (?, ?, ?, ?, ?, 'sending', ?)`)
        .run(event.id, memoryId, circle, event.tags.find((t) => t[0] === "d")[1], JSON.stringify(event), iso());
      db.prepare("UPDATE swarm_pending SET event_id = ?, error = NULL WHERE memory_id = ? AND circle = ?").run(event.id, memoryId, circle);
    })(),
    // The owner's no: never offered again in that circle.
    rejectPending: (memoryId, circle) => db.transaction(() => {
      const tags = JSON.parse(db.prepare("SELECT tags FROM swarm_pending WHERE memory_id = ? AND circle = ?").get(memoryId, circle).tags);
      const topics = tags.filter((t) => t[0] === "t").map((t) => t[1]);
      db.prepare("INSERT OR REPLACE INTO swarm_skipped (memory_id, circle, reason, at, topics) VALUES (?, ?, 'owner: rejected', ?, ?)").run(memoryId, circle, iso(), JSON.stringify(topics));
      db.prepare("DELETE FROM swarm_pending WHERE memory_id = ? AND circle = ?").run(memoryId, circle);
    })(),
    recordSkipped: (memoryId, circle, reason, topics = []) => db.prepare("INSERT OR REPLACE INTO swarm_skipped (memory_id, circle, reason, at, topics) VALUES (?, ?, ?, ?, ?)")
      .run(memoryId, circle, String(reason).slice(0, 300), iso(), JSON.stringify(topics)),
    sharedSince: (sinceIso, circle) => db.prepare("SELECT COUNT(*) n FROM swarm_shared WHERE shared_at >= ? AND circle = ?").get(sinceIso, circle).n,
    shared: (limit = 20, offset = 0) => db.prepare("SELECT * FROM swarm_shared ORDER BY shared_at DESC LIMIT ? OFFSET ?").all(limit, offset),
    sharedOne: (memoryId, circle) => db.prepare("SELECT * FROM swarm_shared WHERE memory_id = ? AND circle = ?").get(memoryId, circle),
    markRevoked: (memoryId, circle) => db.prepare("UPDATE swarm_shared SET revoked_at = ? WHERE memory_id = ? AND circle = ?").run(iso(), memoryId, circle),
    // What was left out since then, with the fact it was (its first words) — the station's "left out, and why".
    skippedSince: (sinceIso) => db.prepare(`SELECT s.memory_id, s.circle, s.reason, s.at, s.topics, m.content FROM swarm_skipped s
      LEFT JOIN memories m ON m.id = s.memory_id WHERE s.at >= ? ORDER BY s.at DESC`).all(sinceIso),
    // Per topic: lessons shared (not revoked) and facts left out, by circle.
    topicCounts() {
      const out = new Map(), bump = (tag, key) => { const c = out.get(tag) ?? { shared: 0, left: 0 }; c[key]++; out.set(tag, c); };
      for (const r of db.prepare("SELECT topics FROM swarm_shared WHERE revoked_at IS NULL").all()) for (const t of json(r.topics, [])) bump(t, "shared");
      for (const r of db.prepare("SELECT topics FROM swarm_skipped").all()) for (const t of json(r.topics, [])) bump(t, "left");
      return out;
    },

    // ── the technologies a fact is about, read from its words (names as the model gave them) ──
    textTopics: () => new Map(db.prepare("SELECT memory_id, topics FROM swarm_fact_topics").all().map((r) => [r.memory_id, json(r.topics, [])])),
    classified: (memoryId) => !!db.prepare("SELECT 1 FROM swarm_fact_topics WHERE memory_id = ?").get(memoryId),
    setTextTopics: (memoryId, names) => {
      textVersion++;
      return db.prepare("INSERT OR REPLACE INTO swarm_fact_topics (memory_id, topics, at) VALUES (?, ?, ?)").run(memoryId, JSON.stringify(names), iso());
    },
    // Moves with every write above (only this store writes the table): what the topic list is counted against.
    textTopicsVersion: () => textVersion,

    // ── which topics are public technology, and their category (the model's verdict, once per topic) ──
    verdict: (tag) => { const r = db.prepare("SELECT public FROM swarm_topics WHERE tag = ?").get(tag); return r ? r.public === 1 : null; },
    verdicts: () => db.prepare("SELECT tag, public = 1 AS public FROM swarm_topics").all().map((r) => ({ tag: r.tag, public: r.public === 1 })),
    judged: (tag) => !!db.prepare("SELECT 1 FROM swarm_topics WHERE tag = ? AND category IS NOT NULL").get(tag),
    categoryOf: (tag) => db.prepare("SELECT category FROM swarm_topics WHERE tag = ?").get(tag)?.category ?? null,
    setVerdict: (tag, pub, category = null) => db.prepare("INSERT OR REPLACE INTO swarm_topics (tag, public, judged_at, category) VALUES (?, ?, ?, ?)")
      .run(tag, pub ? 1 : 0, iso(), category),

    // ── what the relays carry (the catalog), replaced each round per circle ──
    replaceCatalog(circle, rows) {
      db.transaction(() => {
        db.prepare("DELETE FROM swarm_catalog WHERE circle = ?").run(circle);
        const put = db.prepare(`INSERT INTO swarm_catalog (circle, tag, lessons, authors, last_at, sample, seen_at)
          VALUES (@circle, @tag, @lessons, @authors, @lastAt, @sample, @at)`);
        for (const r of rows) put.run({ ...r, circle, at: iso() });
      })();
    },
    catalog: () => db.prepare("SELECT * FROM swarm_catalog").all(),

    // ── what other instances share ──
    // A lesson in (a newer version of the same `d` replaces the older; an older one is ignored), its reactions counted.
    // The owner's hand on the older version — taken into the net, a vote — goes with the lesson to its newer version.
    putLesson(l, circle) {
      db.transaction(() => {
        const before = db.prepare("SELECT event_id FROM swarm_lessons WHERE circle = ? AND pubkey = ? AND d = ?").get(circle, l.pubkey, l.d)?.event_id;
        const changed = db.prepare(`INSERT INTO swarm_lessons (event_id, circle, pubkey, d, content, topics, version, created_at, received_at)
          VALUES (@id, @circle, @pubkey, @d, @content, @topics, @version, @createdAt, @at)
          ON CONFLICT (circle, pubkey, d) DO UPDATE SET event_id = excluded.event_id, content = excluded.content, topics = excluded.topics,
            version = excluded.version, created_at = excluded.created_at, received_at = excluded.received_at, embedding = NULL
          WHERE excluded.created_at > swarm_lessons.created_at`)
          .run({ ...l, circle, topics: JSON.stringify(l.topics), version: l.version ?? null, at: iso() }).changes;
        if (before && changed && before !== l.id) {
          for (const t of ["swarm_taken", "swarm_votes"]) db.prepare(`UPDATE OR REPLACE ${t} SET event_id = ? WHERE event_id = ?`).run(l.id, before);
        }
        recount.run({ id: l.id });
      })();
    },
    // A reaction: one per instance and lesson, the newer counts.
    putReaction(r) {
      if (!r.target) return;
      db.prepare(`INSERT INTO swarm_reactions (target_id, pubkey, value, created_at) VALUES (@target, @pubkey, @value, @createdAt)
        ON CONFLICT (target_id, pubkey) DO UPDATE SET value = excluded.value, created_at = excluded.created_at
        WHERE excluded.created_at >= swarm_reactions.created_at`).run(r);
      recount.run({ id: r.target });
    },
    // A revocation: honoured only for the revoker's own lessons, by id or by address (kind:pubkey:d).
    dropRevoked(del) {
      let n = 0;
      for (const id of del.ids) n += db.prepare("DELETE FROM swarm_lessons WHERE event_id = ? AND pubkey = ?").run(id, del.pubkey).changes;
      for (const a of del.addresses) {
        const [, pubkey, d] = a.split(":");
        if (pubkey === del.pubkey && d) n += db.prepare("DELETE FROM swarm_lessons WHERE pubkey = ? AND d = ?").run(pubkey, d).changes;
      }
      return n;
    },
    unembedded: (limit = 20) => db.prepare("SELECT event_id, content FROM swarm_lessons WHERE embedding IS NULL ORDER BY received_at LIMIT ?").all(limit),
    setEmbedding: (id, vector) => db.prepare("UPDATE swarm_lessons SET embedding = ? WHERE event_id = ?").run(Buffer.from(new Float32Array(vector).buffer), id),
    // The oldest beyond the cap go: the swarm's newest lessons are kept.
    prune: () => db.prepare(`DELETE FROM swarm_lessons WHERE event_id IN (SELECT event_id FROM swarm_lessons ORDER BY created_at DESC LIMIT -1 OFFSET ?)`).run(MAX_LESSONS).changes,
    lessonOne: (eventId) => db.prepare("SELECT * FROM swarm_lessons WHERE event_id = ?").get(eventId),
    // The inbox: the lessons that came in, with how many their author sent, the owner's vote and whether it was taken
    // into the net — a muted author's left out before the limit. circle null: both; topic: lessons tagged with it;
    // order "newest" | "confirmed".
    inbox: ({ circle = null, topic = null, order = "newest", limit = 100 } = {}) => db.prepare(`SELECT l.event_id, l.circle, l.pubkey, l.content, l.topics, l.version,
        l.created_at, l.up, l.down, (SELECT COUNT(*) FROM swarm_lessons x WHERE x.pubkey = l.pubkey) AS by_author,
        v.value AS my_vote, t.memory_id AS taken_as, t.event_id IS NOT NULL AS taken
      FROM swarm_lessons l LEFT JOIN swarm_votes v ON v.event_id = l.event_id LEFT JOIN swarm_taken t ON t.event_id = l.event_id
      WHERE (@circle IS NULL OR l.circle = @circle) AND l.pubkey NOT IN (SELECT pubkey FROM swarm_muted)
        AND (@topic IS NULL OR EXISTS (SELECT 1 FROM json_each(l.topics) WHERE value = @topic))
      ORDER BY ${order === "confirmed" ? "(l.up - l.down) DESC, l.created_at DESC" : "l.created_at DESC"} LIMIT @limit`).all({ circle, topic, limit }),
    // How many lessons of muted authors are kept (hidden from the inbox and from knowledge search).
    hiddenCount: () => db.prepare("SELECT COUNT(*) n FROM swarm_lessons WHERE pubkey IN (SELECT pubkey FROM swarm_muted)").get().n,

    // ── the owner's hand in it ──
    vote: (eventId) => db.prepare("SELECT value FROM swarm_votes WHERE event_id = ?").get(eventId)?.value ?? 0,
    setVote: (eventId, value) => db.prepare("INSERT OR REPLACE INTO swarm_votes (event_id, value, at) VALUES (?, ?, ?)").run(eventId, value, iso()),
    isMuted: (pubkey) => !!db.prepare("SELECT 1 FROM swarm_muted WHERE pubkey = ?").get(pubkey),
    mute: (pubkey, on) => (on ? db.prepare("INSERT OR IGNORE INTO swarm_muted (pubkey, at) VALUES (?, ?)").run(pubkey, iso())
      : db.prepare("DELETE FROM swarm_muted WHERE pubkey = ?").run(pubkey)),
    muted: () => db.prepare("SELECT pubkey, at FROM swarm_muted ORDER BY at DESC").all(),
    take: (eventId, memoryId) => db.prepare("INSERT OR REPLACE INTO swarm_taken (event_id, memory_id, at) VALUES (?, ?, ?)").run(eventId, memoryId, iso()),
    meta: (key) => db.prepare("SELECT value FROM swarm_meta WHERE key = ?").get(key)?.value ?? null,
    setMeta: (key, value) => db.prepare("INSERT OR REPLACE INTO swarm_meta (key, value) VALUES (?, ?)").run(key, String(value)),

    counts: () => ({
      shared: db.prepare("SELECT COUNT(*) n FROM swarm_shared WHERE revoked_at IS NULL").get().n,
      received: db.prepare("SELECT COUNT(*) n FROM swarm_lessons").get().n,
      receivedTeam: db.prepare("SELECT COUNT(*) n FROM swarm_lessons WHERE circle = 'team'").get().n,
      receivedToday: db.prepare("SELECT COUNT(*) n FROM swarm_lessons WHERE received_at >= ?").get(new Date(Date.now() - 86_400_000).toISOString()).n,
      pending: db.prepare("SELECT COUNT(*) n FROM swarm_pending").get().n,
    }),
  };
}
