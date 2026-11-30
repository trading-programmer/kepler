// What comes in from a circle's relays: checked (lib/nostr.js eventFromWire: an event under the circle's label, its
// signature, its size), then kept — a lesson on a topic this instance follows, a reaction, a revocation of the author's
// own lesson. This instance's own events come back from the relays too and are left out, and so are the lessons of an
// author the owner muted.
import { eventFromWire, lessonOf, reactionOf, deletionOf, LABEL, KIND_LESSON, KIND_REACTION, KIND_DELETE } from "./nostr.js";

// → what was done: "lesson" | "reaction" | "revoked" | null (refused or not for us). own: this instance's public keys.
export function ingest(raw, { store, own, topics, circle = "public", label = LABEL, now = Date.now() }) {
  const ev = eventFromWire(raw, now, label);
  if (!ev || own.has(ev.pubkey)) return null;
  if (ev.kind === KIND_LESSON) {
    const l = lessonOf(ev);
    // A relay that ignores the topic filter sends every lesson: only the followed topics are kept.
    if (!l.d || !l.content.trim() || !l.topics.some((t) => topics.has(t)) || store.isMuted(ev.pubkey)) return null;
    store.putLesson(l, circle);
    return "lesson";
  }
  if (ev.kind === KIND_REACTION) { store.putReaction(reactionOf(ev)); return "reaction"; }
  if (ev.kind === KIND_DELETE) return store.dropRevoked(deletionOf(ev)) ? "revoked" : null;
  return null;
}

// The filters a circle subscribes with: lessons on its topics (none while it follows none), and every reaction and
// revocation under its label.
export function subscriptionFilters({ label, topics, since }) {
  return [
    ...(topics.size ? [{ kinds: [KIND_LESSON], "#L": [label], "#t": [...topics], since }] : []),
    { kinds: [KIND_REACTION, KIND_DELETE], "#L": [label], since },
  ];
}
