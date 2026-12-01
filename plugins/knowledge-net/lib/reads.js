// The station's reads of Kepler's tables, over a better-sqlite3 handle (the server's, or a test's): the facts with what
// the trust layer needs, their checks and their code, an entity's facts, the knowledge calls and recalls since a
// point (the live pulses), the swarm's lessons when the Swarm plugin has its tables. Reads only.
export function createReads(db) {
  const has = (table) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  // Archived facts are gone from the net; expired ones stay (the trust layer fades them). No dossiers, as the graph.
  const LIVE = "archived_at IS NULL AND (source IS NULL OR source != 'dossier')";
  const FACT = "id, content, created_at AS createdAt, source, confirmed_at AS confirmedAt, evaluation_status AS evaluation, valid_until AS validUntil";
  return {
    hasSwarm: () => has("swarm_lessons"),
    facts: () => db.prepare(`SELECT id, entities, source, confirmed_at AS confirmedAt, evaluation_status AS evaluation, valid_until AS validUntil
      FROM memories WHERE ${LIVE}`).all(),
    checks: () => (has("fact_checks") ? db.prepare("SELECT fact, state, answer, verdict FROM fact_checks").all() : []),
    checksOf: (ids) => (has("fact_checks") && ids.length
      ? db.prepare("SELECT fact, state, answer, verdict FROM fact_checks WHERE fact IN (SELECT value FROM json_each(?))").all(JSON.stringify(ids)) : []),
    links: () => (has("atlas_links") ? db.prepare("SELECT fact, node FROM atlas_links").all() : []),
    factsOfEntity: (key) => db.prepare(`SELECT ${FACT} FROM memories WHERE ${LIVE}
      AND id IN (SELECT m.id FROM memories m, json_each(m.entities) je WHERE je.value = ?) ORDER BY created_at DESC LIMIT 200`).all(key),
    factsOfUnit: (key) => (has("atlas_links") ? db.prepare(`SELECT ${FACT} FROM memories WHERE ${LIVE}
      AND id IN (SELECT fact FROM atlas_links WHERE node = ?) ORDER BY created_at DESC LIMIT 200`).all(key) : []),
    // The code the atlas links an entity's facts to, the most facts first.
    unitsOfFacts: (ids) => (has("atlas_links") && ids.length ? db.prepare(`SELECT node, COUNT(*) AS facts FROM atlas_links
      WHERE fact IN (SELECT value FROM json_each(?)) GROUP BY node ORDER BY facts DESC LIMIT 16`).all(JSON.stringify(ids)) : []),
    // Candidates for a fact search: every term in the text.
    factsWith: (terms) => (terms.length ? db.prepare(`SELECT id, content, created_at FROM memories WHERE ${LIVE}
      ${terms.map(() => "AND content LIKE ? ESCAPE '\\'").join(" ")} ORDER BY created_at DESC LIMIT 300`)
      .all(...terms.map((t) => `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)) : []),
    // The live pulses' sources, each after its cursor.
    lastCallId: () => db.prepare("SELECT COALESCE(MAX(id), 0) FROM knowledge_calls").pluck().get(),
    callsAfter: (id) => db.prepare("SELECT id, ts, tool, cwd, input FROM knowledge_calls WHERE id > ? ORDER BY id LIMIT 100").all(id),
    recalledAfter: (iso) => db.prepare(`SELECT id, last_recalled_at AS at FROM memories WHERE last_recalled_at > ? AND ${LIVE}
      ORDER BY last_recalled_at LIMIT 200`).all(iso),
    // The lessons that came in, the newest first, without muted authors (the Swarm station's mute).
    lessons: (limit = 300) => db.prepare(`SELECT event_id, circle, content, topics, created_at, up FROM swarm_lessons
      ${has("swarm_muted") ? "WHERE pubkey NOT IN (SELECT pubkey FROM swarm_muted)" : ""} ORDER BY created_at DESC LIMIT ?`).all(limit),
    lessonsAfter: (iso) => db.prepare(`SELECT event_id, circle, content, topics, created_at, up, received_at FROM swarm_lessons WHERE received_at > ?
      ${has("swarm_muted") ? "AND pubkey NOT IN (SELECT pubkey FROM swarm_muted)" : ""} ORDER BY received_at LIMIT 50`).all(iso),
  };
}
