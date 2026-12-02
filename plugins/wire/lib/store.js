// The wire's tables: the items the sources gave (one line each, kept a week), the stories they are bundled into — by a
// ticket key, a pull request, a chat, else each its own — with the editor's headline, importance and context, and each
// source's state: its watermark, what it keeps between reads (ETags, a snapshot), its calls today, its backoff.
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS wire_items (
  id TEXT PRIMARY KEY, source TEXT NOT NULL, at TEXT NOT NULL, text TEXT NOT NULL, actor TEXT, place TEXT, url TEXT,
  refs TEXT NOT NULL DEFAULT '[]', mine INTEGER NOT NULL DEFAULT 0, level TEXT NOT NULL DEFAULT 'normal', story INTEGER NOT NULL,
  collected_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wire_items_story ON wire_items(story, at);
CREATE INDEX IF NOT EXISTS idx_wire_items_at ON wire_items(at);
CREATE TABLE IF NOT EXISTS wire_stories (
  id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, first_at TEXT NOT NULL, at TEXT NOT NULL,
  sources TEXT NOT NULL DEFAULT '[]', items INTEGER NOT NULL DEFAULT 0, level TEXT NOT NULL DEFAULT 'normal',
  mine INTEGER NOT NULL DEFAULT 0, headline TEXT, context TEXT, edited_level TEXT, dirty INTEGER NOT NULL DEFAULT 1,
  edited_at TEXT, seen INTEGER NOT NULL DEFAULT 0, url TEXT, place TEXT
);
CREATE INDEX IF NOT EXISTS idx_wire_stories_key ON wire_stories(key, at);
CREATE INDEX IF NOT EXISTS idx_wire_stories_at ON wire_stories(at);
CREATE INDEX IF NOT EXISTS idx_wire_stories_dirty ON wire_stories(dirty) WHERE dirty = 1;
CREATE TABLE IF NOT EXISTS wire_sources (
  key TEXT PRIMARY KEY, plugin TEXT, label TEXT, how TEXT, last_run_at TEXT, last_ok_at TEXT, watermark TEXT,
  state TEXT NOT NULL DEFAULT '{}', day TEXT, calls INTEGER NOT NULL DEFAULT 0, free INTEGER NOT NULL DEFAULT 0,
  items INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0, backoff_until TEXT, error TEXT, waits TEXT
);
CREATE TABLE IF NOT EXISTS wire_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;
// Version 2: muting. An item names the recurring thing it is about (topic: a Jenkins job, a workflow, a page, a chat)
// and whether it is routine (ok: a build that passed); a mute leaves out a topic's items, all or only the routine ones.
export const MUTES_V2 = `
ALTER TABLE wire_items ADD COLUMN topic TEXT;
ALTER TABLE wire_items ADD COLUMN topic_label TEXT;
ALTER TABLE wire_items ADD COLUMN ok INTEGER;
CREATE INDEX IF NOT EXISTS idx_wire_items_topic ON wire_items(topic);
CREATE TABLE IF NOT EXISTS wire_mutes (topic TEXT PRIMARY KEY, label TEXT, mode TEXT NOT NULL, at TEXT NOT NULL);
UPDATE wire_items SET topic = source || ':' || COALESCE(place, '?'), topic_label = COALESCE(place, source),
  ok = CASE WHEN source IN ('jenkins', 'actions') THEN (text LIKE '% passed%') END WHERE topic IS NULL;
`;
export const MUTE_MODES = ["all", "routine"];

const RANK = { low: 0, normal: 1, high: 2 };
export const higher = (a, b) => (RANK[b] > RANK[a] ? b : a);
export const LEVELS = Object.keys(RANK);
// An item joins its story while the story moved within this long; later the same key opens a new story.
export const STORY_WINDOW_MS = 48 * 3_600_000;
const json = (s, dflt) => { try { return JSON.parse(s); } catch { return dflt; } };

export function createStore(db) {
  const q = {
    item: db.prepare("SELECT 1 FROM wire_items WHERE id = ?"),
    addItem: db.prepare(`INSERT INTO wire_items (id, source, at, text, actor, place, url, refs, mine, level, story, collected_at, topic, topic_label, ok)
      VALUES (@id, @source, @at, @text, @actor, @place, @url, @refs, @mine, @level, @story, @collected, @topic, @topicLabel, @ok)`),
    mutes: db.prepare("SELECT topic, label, mode, at FROM wire_mutes ORDER BY at DESC"),
    mute: db.prepare("INSERT INTO wire_mutes (topic, label, mode, at) VALUES (?, ?, ?, ?) ON CONFLICT(topic) DO UPDATE SET label = excluded.label, mode = excluded.mode, at = excluded.at"),
    unmute: db.prepare("DELETE FROM wire_mutes WHERE topic = ?"),
    mutedStories: db.prepare("SELECT DISTINCT story FROM wire_items WHERE topic = ? AND (? = 'all' OR ok = 1)"),
    dropMuted: db.prepare("DELETE FROM wire_items WHERE topic = ? AND (? = 'all' OR ok = 1)"),
    recount: db.prepare(`UPDATE wire_stories SET items = (SELECT COUNT(*) FROM wire_items WHERE story = wire_stories.id),
      at = COALESCE((SELECT MAX(at) FROM wire_items WHERE story = wire_stories.id), at) WHERE id = ?`),
    dropEmpty: db.prepare("DELETE FROM wire_stories WHERE id = ? AND items = 0"),
    storyOf: db.prepare("SELECT * FROM wire_stories WHERE key = ? AND at >= ? ORDER BY at DESC LIMIT 1"),
    newStory: db.prepare(`INSERT INTO wire_stories (key, first_at, at, sources, items, level, mine, url, place)
      VALUES (@key, @at, @at, @sources, 1, @level, @mine, @url, @place)`),
    joinStory: db.prepare(`UPDATE wire_stories SET at = MAX(at, @at), first_at = MIN(first_at, @at), sources = @sources, items = items + 1,
      level = @level, mine = MAX(mine, @mine), url = COALESCE(url, @url), place = COALESCE(place, @place), dirty = 1, seen = 0 WHERE id = @id`),
    itemsOf: db.prepare("SELECT * FROM wire_items WHERE story = ? ORDER BY at"),
    recent: db.prepare("SELECT * FROM wire_stories WHERE at >= ? ORDER BY at DESC LIMIT ?"),
    dirty: db.prepare("SELECT * FROM wire_stories WHERE dirty = 1 ORDER BY at DESC LIMIT ?"),
    edited: db.prepare("UPDATE wire_stories SET headline = @headline, context = @context, edited_level = @level, dirty = 0, edited_at = @at WHERE id = @id"),
    story: db.prepare("SELECT * FROM wire_stories WHERE id = ?"),
    unread: db.prepare("SELECT COUNT(*) n FROM wire_stories WHERE seen = 0 AND at >= ?"),
    seen: db.prepare("UPDATE wire_stories SET seen = 1 WHERE id = ?"),
    allSeen: db.prepare("UPDATE wire_stories SET seen = 1 WHERE seen = 0"),
    since: db.prepare("SELECT at FROM wire_items WHERE at >= ?"),
    source: db.prepare("SELECT * FROM wire_sources WHERE key = ?"),
    sources: db.prepare("SELECT * FROM wire_sources ORDER BY key"),
    upsertSource: db.prepare(`INSERT INTO wire_sources (key) VALUES (?) ON CONFLICT(key) DO NOTHING`),
    getMeta: db.prepare("SELECT value FROM wire_meta WHERE key = ?"),
    setMeta: db.prepare("INSERT INTO wire_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"),
    pruneItems: db.prepare("DELETE FROM wire_items WHERE at < ?"),
    pruneStories: db.prepare("DELETE FROM wire_stories WHERE at < ?"),
  };

  // A story as the UI and the editor read it: its items oldest first, the editor's words where it has them.
  const shape = (s) => s && {
    id: s.id, key: s.key, at: s.at, firstAt: s.first_at, sources: json(s.sources, []), count: s.items,
    level: s.edited_level ?? s.level, mine: !!s.mine, headline: s.headline, context: s.context, edited: !!s.edited_at,
    seen: !!s.seen, url: s.url, place: s.place,
    items: q.itemsOf.all(s.id).map((i) => ({ id: i.id, source: i.source, at: i.at, text: i.text, actor: i.actor, place: i.place, url: i.url, refs: json(i.refs, []), mine: !!i.mine, level: i.level,
      topic: i.topic ?? null, topicLabel: i.topic_label ?? null, ok: i.ok == null ? null : !!i.ok })),
  };
  // Whether a mute leaves an item out: all of its topic, or its routine ones.
  const mutedBy = (mutes, it) => { const m = mutes.get(it.topic); return m === "all" || (m === "routine" && it.ok === true); };

  // New items into their stories; an item already kept is skipped (a source's windows overlap). Returns the new ones.
  // keyOf(item) → the story key (stories.js).
  const addItems = db.transaction((items, keyOf, now = new Date().toISOString()) => {
    const added = [], mutes = new Map(q.mutes.all().map((m) => [m.topic, m.mode]));
    for (const it of items) {
      if (q.item.get(it.id) || mutedBy(mutes, it)) continue;
      const key = keyOf(it), level = LEVELS.includes(it.level) ? it.level : "normal";
      const open = q.storyOf.get(key, new Date(Date.parse(it.at) - STORY_WINDOW_MS).toISOString());
      let story;
      if (open) {
        const sources = [...new Set([...json(open.sources, []), it.source])];
        q.joinStory.run({ id: open.id, at: it.at, sources: JSON.stringify(sources), level: higher(open.level, level), mine: it.mine ? 1 : 0, url: it.url ?? null, place: it.place ?? null });
        story = open.id;
      } else {
        story = Number(q.newStory.run({ key, at: it.at, sources: JSON.stringify([it.source]), level, mine: it.mine ? 1 : 0, url: it.url ?? null, place: it.place ?? null }).lastInsertRowid);
      }
      q.addItem.run({ id: it.id, source: it.source, at: it.at, text: it.text, actor: it.actor ?? null, place: it.place ?? null, url: it.url ?? null,
        refs: JSON.stringify(it.refs ?? []), mine: it.mine ? 1 : 0, level, story, collected: now,
        topic: it.topic ?? null, topicLabel: it.topicLabel ?? null, ok: it.ok == null ? null : it.ok ? 1 : 0 });
      added.push({ ...it, story });
    }
    return added;
  });

  return {
    addItems,
    stories: ({ since, limit = 60 } = {}) => q.recent.all(since, limit).map(shape),
    story: (id) => shape(q.story.get(id)),
    dirtyStories: (limit = 10) => q.dirty.all(limit).map(shape),
    setEdited: (id, { headline, context, level }, at = new Date().toISOString()) =>
      q.edited.run({ id, headline: headline ?? null, context: context ?? null, level: LEVELS.includes(level) ? level : null, at }),
    unread: (since) => q.unread.get(since).n,
    markSeen: db.transaction((ids) => { for (const id of ids) q.seen.run(id); }),
    markAllSeen: () => q.allSeen.run().changes,
    // The items of the last two hours in twelve ten-minute buckets, oldest first.
    pulse: (now = Date.now()) => {
      const b = Array(12).fill(0);
      for (const { at } of q.since.all(new Date(now - 120 * 60_000).toISOString())) {
        const k = 11 - Math.floor((now - Date.parse(at)) / 600_000);
        if (k >= 0 && k < 12) b[k]++;
      }
      return b;
    },
    source: (key) => { q.upsertSource.run(key); const r = q.source.get(key); return { ...r, state: json(r.state, {}) }; },
    sources: () => q.sources.all().map((r) => ({ ...r, state: undefined })),
    saveSource: (key, patch) => {
      q.upsertSource.run(key);
      const cols = Object.keys(patch);
      if (!cols.length) return;
      const vals = cols.map((c) => (c === "state" ? JSON.stringify(patch[c] ?? {}) : patch[c]));
      db.prepare(`UPDATE wire_sources SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE key = ?`).run(...vals, key);
    },
    // A topic muted — all its items or its routine ones —, what is kept of it gone too: its stories counted again, an
    // empty one dropped. Returns how many stories it touched.
    mute: db.transaction((topic, label, mode, at = new Date().toISOString()) => {
      if (!topic || !MUTE_MODES.includes(mode)) throw new Error(`a mute needs a topic and one of ${MUTE_MODES.join(", ")}`);
      q.mute.run(topic, label ?? null, mode, at);
      const stories = q.mutedStories.all(topic, mode).map((r) => r.story);
      q.dropMuted.run(topic, mode);
      for (const id of stories) { q.recount.run(id); q.dropEmpty.run(id); }
      return stories.length;
    }),
    unmute: (topic) => q.unmute.run(topic).changes,
    mutes: () => q.mutes.all(),
    meta: (key) => { const r = q.getMeta.get(key); return r ? json(r.value, null) : null; },
    setMeta: (key, value) => q.setMeta.run(key, JSON.stringify(value)),
    prune: (before) => ({ items: q.pruneItems.run(before).changes, stories: q.pruneStories.run(before).changes }),
  };
}
