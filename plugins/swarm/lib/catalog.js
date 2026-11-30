// The catalog: what a circle's relays carry, by topic — from one ask for the label's recent lessons (no topic filter), each
// checked like any lesson that comes in. Per topic: its lessons (one per author and text), its authors, the newest, and
// the newest lesson as its sample. Reading only: the ask says nothing about the owner.
import { eventFromWire, lessonOf, KIND_LESSON } from "./nostr.js";

export const CATALOG_DAYS = 90;

// The filters of that ask.
export const catalogFilters = ({ label, now = Date.now(), limit = 500 }) => [{ kinds: [KIND_LESSON], "#L": [label], since: Math.floor(now / 1000) - CATALOG_DAYS * 86_400, limit }];

// raw events → [{ tag, lessons, authors, lastAt, sample }], the busiest first.
export function tally(events, { label, now = Date.now() }) {
  const newest = new Map(); // pubkey:d → lesson (a newer version replaces)
  // The same event from several relays is checked once: a signature check costs about a millisecond on the loop.
  const seen = new Set();
  for (const raw of events) {
    if (!raw || typeof raw.id !== "string" || seen.has(raw.id)) continue;
    seen.add(raw.id);
    const ev = eventFromWire(raw, now, label);
    if (!ev || ev.kind !== KIND_LESSON) continue;
    const l = lessonOf(ev);
    if (!l.d || !l.content.trim()) continue;
    const key = `${l.pubkey}:${l.d}`;
    if (!newest.has(key) || newest.get(key).createdAt < l.createdAt) newest.set(key, l);
  }
  const topics = new Map();
  for (const l of newest.values()) {
    for (const tag of new Set(l.topics)) {
      const t = topics.get(tag) ?? { tag, lessons: 0, authors: new Set(), lastAt: 0, sample: null };
      t.lessons++;
      t.authors.add(l.pubkey);
      if (l.createdAt > t.lastAt) { t.lastAt = l.createdAt; t.sample = l.content.slice(0, 400); }
      topics.set(tag, t);
    }
  }
  return [...topics.values()].map((t) => ({ ...t, authors: t.authors.size })).sort((a, b) => b.lessons - a.lessons || b.lastAt - a.lastAt);
}
