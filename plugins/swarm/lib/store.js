// The swarm's tables: what this instance shared (and revoked), the facts it looked at and left out, the lessons other
// instances shared, and their reactions. The lessons are kept apart from the owner's knowledge net: they are strangers'
// words, found by knowledge_search in a section of their own (mcp/knowledgeTools.mjs swarmSection).
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS swarm_shared (
  memory_id INTEGER PRIMARY KEY, event_id TEXT NOT NULL, d TEXT NOT NULL, lesson TEXT NOT NULL, topics TEXT NOT NULL,
  shared_at TEXT NOT NULL, relays INTEGER NOT NULL DEFAULT 0, revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS swarm_skipped (memory_id INTEGER PRIMARY KEY, reason TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS swarm_lessons (
  event_id TEXT PRIMARY KEY, pubkey TEXT NOT NULL, d TEXT NOT NULL, content TEXT NOT NULL, topics TEXT NOT NULL,
  version TEXT, created_at INTEGER NOT NULL, received_at TEXT NOT NULL, up INTEGER NOT NULL DEFAULT 0,
  down INTEGER NOT NULL DEFAULT 0, embedding BLOB, UNIQUE (pubkey, d)
);
CREATE INDEX IF NOT EXISTS idx_swarm_lessons_unembedded ON swarm_lessons(received_at) WHERE embedding IS NULL;
CREATE TABLE IF NOT EXISTS swarm_reactions (
  target_id TEXT NOT NULL, pubkey TEXT NOT NULL, value INTEGER NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (target_id, pubkey)
);
`;

const MAX_LESSONS = 20_000;

export function createStore(db) {
  const iso = () => new Date().toISOString();
  const recount = db.prepare(`UPDATE swarm_lessons SET
    up = (SELECT COUNT(*) FROM swarm_reactions WHERE target_id = @id AND value = 1),
    down = (SELECT COUNT(*) FROM swarm_reactions WHERE target_id = @id AND value = -1) WHERE event_id = @id`);
  return {
    // ── what this instance shares ──
    handled: (memoryId) => !!db.prepare("SELECT 1 FROM swarm_shared WHERE memory_id = ? UNION SELECT 1 FROM swarm_skipped WHERE memory_id = ?").get(memoryId, memoryId),
    recordShared: ({ memoryId, event, lesson, topics, relays }) => db.prepare(`INSERT OR REPLACE INTO swarm_shared
      (memory_id, event_id, d, lesson, topics, shared_at, relays) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(memoryId, event.id, event.tags.find((t) => t[0] === "d")[1], lesson, JSON.stringify(topics), iso(), relays),
    recordSkipped: (memoryId, reason) => db.prepare("INSERT OR REPLACE INTO swarm_skipped (memory_id, reason, at) VALUES (?, ?, ?)").run(memoryId, String(reason).slice(0, 300), iso()),
    sharedSince: (sinceIso) => db.prepare("SELECT COUNT(*) n FROM swarm_shared WHERE shared_at >= ?").get(sinceIso).n,
    shared: (limit = 20) => db.prepare("SELECT * FROM swarm_shared ORDER BY shared_at DESC LIMIT ?").all(limit),
    sharedOne: (memoryId) => db.prepare("SELECT * FROM swarm_shared WHERE memory_id = ?").get(memoryId),
    markRevoked: (memoryId) => db.prepare("UPDATE swarm_shared SET revoked_at = ? WHERE memory_id = ?").run(iso(), memoryId),

    // ── what other instances share ──
    // A lesson in (a newer version of the same `d` replaces the older; an older one is ignored), its reactions counted.
    putLesson(l) {
      db.prepare(`INSERT INTO swarm_lessons (event_id, pubkey, d, content, topics, version, created_at, received_at)
        VALUES (@id, @pubkey, @d, @content, @topics, @version, @createdAt, @at)
        ON CONFLICT (pubkey, d) DO UPDATE SET event_id = excluded.event_id, content = excluded.content, topics = excluded.topics,
          version = excluded.version, created_at = excluded.created_at, received_at = excluded.received_at, embedding = NULL
        WHERE excluded.created_at > swarm_lessons.created_at`)
        .run({ ...l, topics: JSON.stringify(l.topics), version: l.version ?? null, at: iso() });
      recount.run({ id: l.id });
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
    lessons: (limit = 10) => db.prepare("SELECT event_id, content, topics, up, down, created_at FROM swarm_lessons ORDER BY received_at DESC LIMIT ?").all(limit),
    counts: () => ({
      shared: db.prepare("SELECT COUNT(*) n FROM swarm_shared WHERE revoked_at IS NULL").get().n,
      received: db.prepare("SELECT COUNT(*) n FROM swarm_lessons").get().n,
      receivedToday: db.prepare("SELECT COUNT(*) n FROM swarm_lessons WHERE received_at >= ?").get(new Date(Date.now() - 86_400_000).toISOString()).n,
    }),
  };
}
