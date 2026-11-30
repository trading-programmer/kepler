// What comes in from the relays: checked (lib/nostr.js eventFromWire: a labelled event, its signature, its size), then
// kept — a lesson on a topic this instance follows, a reaction, a revocation of the author's own lesson. This instance's
// own events come back from the relays too and are left out.
import { eventFromWire, lessonOf, reactionOf, deletionOf, KIND_LESSON, KIND_REACTION, KIND_DELETE } from "./nostr.js";

// → what was done: "lesson" | "reaction" | "revoked" | null (refused or not for us).
export function ingest(raw, { store, ownPubkey, topics, now = Date.now() }) {
  const ev = eventFromWire(raw, now);
  if (!ev || ev.pubkey === ownPubkey) return null;
  if (ev.kind === KIND_LESSON) {
    const l = lessonOf(ev);
    // A relay that ignores the topic filter sends every lesson: only the followed topics are kept.
    if (!l.d || !l.content.trim() || !l.topics.some((t) => topics.has(t))) return null;
    store.putLesson(l);
    return "lesson";
  }
  if (ev.kind === KIND_REACTION) { store.putReaction(reactionOf(ev)); return "reaction"; }
  if (ev.kind === KIND_DELETE) return store.dropRevoked(deletionOf(ev)) ? "revoked" : null;
  return null;
}

// The filters this instance subscribes with: lessons on its topics, and every reaction and revocation under the label.
export function subscriptionFilters({ label, topics, since }) {
  return [
    { kinds: [KIND_LESSON], "#L": [label], "#t": [...topics], since },
    { kinds: [KIND_REACTION, KIND_DELETE], "#L": [label], since },
  ];
}
