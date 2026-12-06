// What the install's knowledge net says, compact enough for one prompt: its strongest topics, what came up lately, how
// big it has grown and since when. People and tickets are left out: a look is about what the owner works on and loves,
// never about someone.

const DAY = 86_400_000;
const SKIPPED_KINDS = "('person', 'ticket')";

export function knowledgeDigest(db, { now = Date.now() } = {}) {
  const iso = (t) => new Date(t).toISOString();
  const strongest = db.prepare(`SELECT kind, name, factCount FROM entities WHERE factCount > 0 AND kind NOT IN ${SKIPPED_KINDS}
    ORDER BY factCount DESC, name LIMIT 12`).all();
  const lately = db.prepare(`SELECT kind, name, factCount FROM entities WHERE factCount > 0 AND kind NOT IN ${SKIPPED_KINDS} AND lastSeenAt >= ?
    ORDER BY factCount DESC, name LIMIT 8`).all(iso(now - 30 * DAY));
  const recentFacts = db.prepare(`SELECT content FROM memories WHERE archived_at IS NULL AND created_at >= ? ORDER BY created_at DESC LIMIT 12`)
    .pluck().all(iso(now - 14 * DAY)).map((t) => (t.length > 180 ? `${t.slice(0, 177)}…` : t));
  const facts = db.prepare(`SELECT COUNT(*) FROM memories WHERE archived_at IS NULL`).pluck().get();
  const topics = db.prepare(`SELECT COUNT(*) FROM entities WHERE factCount > 0`).pluck().get();
  const first = db.prepare(`SELECT MIN(created_at) FROM memories`).pluck().get();
  return { strongest, lately, recentFacts, facts, topics, daysKnown: first ? Math.floor((now - Date.parse(first)) / DAY) : 0 };
}

// The digest as the prompt's lines.
export function digestText(d) {
  const list = (rows) => (rows.length ? rows.map((r) => `- ${r.name} (${r.kind}, ${r.factCount} facts)`).join("\n") : "- (none yet)");
  return [
    `The knowledge net holds ${d.facts} facts about ${d.topics} topics, gathered over ${d.daysKnown} days.`,
    "", "Strongest topics:", list(d.strongest),
    "", "Topics of the last 30 days:", list(d.lately),
    "", "Facts of the last 14 days:", d.recentFacts.length ? d.recentFacts.map((t) => `- ${t}`).join("\n") : "- (none)",
  ].join("\n");
}
