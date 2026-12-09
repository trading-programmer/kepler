// Nostr for the swarm: the instance's key, the three events it writes (a lesson, a reaction to one, the revocation of
// its own), the check of what comes in, and a small pool of relay connections (Node's own WebSocket).
//
// A lesson is a NIP-78 app-data event (kind 30078, addressable by its `d`) labelled `kepler.swarm` (NIP-32), so a relay
// that keeps the common kinds keeps it, and a filter on the label finds Kepler's lessons and nothing else. A team's
// lessons carry `kepler.swarm.team` instead and go only to the team's relay: each circle takes in its own label only,
// so a team's lesson never counts as a public one.
import crypto from "node:crypto";
import { generateSecretKey, getPublicKey, finalizeEvent, verifyEvent } from "nostr-tools/pure";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";

export const KIND_LESSON = 30078;
export const KIND_REACTION = 7;
export const KIND_DELETE = 5;
export const LABEL = "kepler.swarm";
export const TEAM_LABEL = "kepler.swarm.team";
const MAX_CONTENT = 1200;

export const newSecretKey = () => bytesToHex(generateSecretKey());

// The team's relays as the team circle takes them: the team's own — wss only (lessons there name the team's systems, a
// token goes with each connection), never one the public circle uses nor a known public relay, where a lesson naming
// the team's systems would be everyone's. → { ok: [url], refused: [{ url, why }] }.
const KNOWN_PUBLIC = ["relay.damus.io", "nos.lol", "relay.primal.net", "relay.nostr.band", "relay.snort.social", "nostr.wine", "nostr.mom", "relay.nostr.bg", "offchain.pub", "purplepag.es"];
export function teamRelaysOf(urls, publicUrls = []) {
  const hostOf = (u) => { try { return new URL(String(u).trim()).host.toLowerCase(); } catch { return null; } };
  const publicHosts = new Set([...KNOWN_PUBLIC, ...publicUrls.map(hostOf).filter(Boolean)]);
  const ok = [], refused = [];
  for (const url of urls) {
    const host = hostOf(url);
    if (!host || !/^wss:\/\//i.test(String(url).trim())) refused.push({ url, why: "not a wss:// address" });
    else if (publicHosts.has(host)) refused.push({ url, why: "a public relay" });
    else ok.push(String(url).trim());
  }
  return { ok, refused };
}
export const publicKeyOf = (skHex) => getPublicKey(hexToBytes(skHex));
const nowSec = (now) => Math.floor(now / 1000);
// When a lesson or a vote says it was made: its hour, a few hours back at random — the second it was signed, over a few
// dozen lessons, draws the owner's working day. A revocation keeps its exact time: a relay honours one only when it is
// newer than what it revokes. jitter: in [0, 1).
const HOUR_MS = 3_600_000, BLUR_MS = 4 * HOUR_MS;
export const blurredSec = (now, jitter = Math.random()) => Math.floor((now - jitter * BLUR_MS) / HOUR_MS) * 3600;
const tagOf = (ev, name) => ev.tags.find((t) => t[0] === name)?.[1] ?? null;
const tagsOf = (ev, name) => ev.tags.filter((t) => t[0] === name).map((t) => t[1]);

// A lesson's tags as Kepler writes them: the topics it is tagged with, the version it speaks of. Its `d` is its text's
// hash: the same lesson written again replaces itself.
export function lessonTags({ text, topics, version = null }, label = LABEL) {
  const d = crypto.createHash("sha256").update(text).digest("hex").slice(0, 32);
  const tags = [["d", d], ["L", label], ["l", "lesson", label], ...topics.map((t) => ["t", t])];
  if (version) tags.push(["v", String(version).slice(0, 40)]);
  return tags;
}
// A lesson signed from its fields exactly as given — what the owner approved is what is signed.
export const signLesson = ({ content, tags }, skHex, now = Date.now(), jitter = Math.random()) =>
  finalizeEvent({ kind: KIND_LESSON, created_at: blurredSec(now, jitter), tags, content }, hexToBytes(skHex));
export const lessonEvent = ({ text, topics, version = null }, skHex, now = Date.now(), label = LABEL, jitter = Math.random()) =>
  signLesson({ content: text, tags: lessonTags({ text, topics, version }, label) }, skHex, now, jitter);

// "It worked for me" (+) or "it is wrong" (-) about another instance's lesson (NIP-25).
export function reactionEvent(target, up, skHex, now = Date.now(), label = LABEL) {
  return finalizeEvent({ kind: KIND_REACTION, created_at: blurredSec(now), content: up ? "+" : "-",
    tags: [["e", target.id], ["p", target.pubkey], ["k", String(KIND_LESSON)], ["L", label], ["l", "reaction", label]] }, hexToBytes(skHex));
}

// The revocation of one's own lesson (NIP-09): a request every relay and every instance may honour — not a deletion.
// ids: every event ever sent for it; ds: their addresses' `d`.
export function deletionEvent({ ids, pubkey, ds }, skHex, now = Date.now(), label = LABEL) {
  return finalizeEvent({ kind: KIND_DELETE, created_at: nowSec(now), content: "revoked by its author",
    tags: [...ids.map((id) => ["e", id]), ...ds.map((d) => ["a", `${KIND_LESSON}:${pubkey}:${d}`]), ["k", String(KIND_LESSON)], ["L", label], ["l", "deletion", label]] }, hexToBytes(skHex));
}

// An event as it came off the wire, or null. Parsed fresh — nostr-tools keeps a verification's outcome on the object (a
// symbol a spread copies), so only a freshly parsed object is checked by its content and signature. Then what Kepler
// takes from the swarm at all: a lesson, reaction or revocation under the circle's label, of a sane size, not from the
// future.
export function eventFromWire(raw, now = Date.now(), label = LABEL) {
  let ev;
  try { ev = JSON.parse(typeof raw === "string" ? raw : JSON.stringify(raw)); } catch { return null; }
  if (!ev || typeof ev !== "object" || !Array.isArray(ev.tags) || typeof ev.content !== "string") return null;
  if (![KIND_LESSON, KIND_REACTION, KIND_DELETE].includes(ev.kind)) return null;
  if (!ev.tags.every((t) => Array.isArray(t) && t.every((x) => typeof x === "string"))) return null;
  if (tagOf(ev, "L") !== label) return null;
  if (ev.content.length > MAX_CONTENT || ev.tags.length > 24) return null;
  if (ev.created_at > nowSec(now) + 600) return null;
  return verifyEvent(ev) ? ev : null;
}

// What an event says, read off its tags. A topic is kept only in the form Kepler writes one (lib/sanitize.js topicTag:
// lower case, digits, dashes, at most 40): a stranger's tag is shown, followed and put to the model, so it carries no
// sentence.
const TOPIC_TAG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const lessonOf = (ev) => ({ id: ev.id, pubkey: ev.pubkey, d: tagOf(ev, "d"), content: ev.content,
  topics: tagsOf(ev, "t").filter((t) => t.length <= 40 && TOPIC_TAG.test(t)).slice(0, 8),
  version: tagOf(ev, "v"), createdAt: ev.created_at });
export const reactionOf = (ev) => ({ target: tagOf(ev, "e"), pubkey: ev.pubkey, value: ev.content === "-" ? -1 : 1, createdAt: ev.created_at });
export const deletionOf = (ev) => ({ pubkey: ev.pubkey, ids: tagsOf(ev, "e"), addresses: tagsOf(ev, "a") });

// The relays: one connection each, opened again after a drop (5 s, doubling to 5 min), the subscriptions sent again on
// each open. onEvent(raw, url) gets an EVENT's payload as it came; publish(ev) sends to every open relay and answers how
// many accepted it (their OK within 8 s); query(filters) asks once — what the relays have, until each says it sent all
// (EOSE) or the wait is over — and closes the ask again. headers go with each connection's upgrade (a team relay's token
// behind its proxy; Node's WebSocket takes them, a browser's would not).
export function createPool({ urls, onEvent, headers = null, log = console, WebSocketImpl = globalThis.WebSocket }) {
  const relays = new Map();
  const subs = new Map(); // id → filters
  const waiting = new Map(); // event id → { resolve, ok, failed, left }
  const queries = new Map(); // ask id → { events, left, resolve, timer }
  let closed = false, asks = 0;

  function open(url) {
    const r = relays.get(url) ?? { url, ws: null, up: false, delay: 5000, timer: null };
    relays.set(url, r);
    let ws;
    try { ws = headers ? new WebSocketImpl(url, { headers }) : new WebSocketImpl(url); } catch (e) { log.warn(`[swarm] ${url}: ${e.message}`); return retry(r); }
    r.ws = ws;
    ws.onopen = () => {
      r.up = true;
      r.delay = 5000;
      for (const [id, filters] of subs) ws.send(JSON.stringify(["REQ", id, ...filters]));
    };
    ws.onmessage = (m) => {
      let msg;
      try { msg = JSON.parse(String(m.data)); } catch { return; }
      if (!Array.isArray(msg)) return;
      // An ask's events are the ask's — also those a relay still sends after it ended: never taken in as a subscription's.
      if (msg[0] === "EVENT" && msg[2]) { if (String(msg[1]).startsWith("ask-")) queries.get(msg[1])?.events.push(msg[2]); else onEvent(msg[2], url); }
      else if (msg[0] === "EOSE" && queries.has(msg[1])) {
        try { ws.send(JSON.stringify(["CLOSE", msg[1]])); } catch { /* gone */ }
        if (--queries.get(msg[1]).left <= 0) finish(msg[1]);
      }
      else if (msg[0] === "OK") settle(msg[1], url, msg[2] === true, msg[3]);
      else if (msg[0] === "NOTICE" || msg[0] === "CLOSED") log.warn(`[swarm] ${url}: ${msg.slice(1).join(" ")}`);
    };
    ws.onclose = () => { r.up = false; retry(r); };
    ws.onerror = () => { /* onclose follows */ };
  }
  function retry(r) {
    r.up = false;
    if (closed || r.timer) return;
    r.timer = setTimeout(() => { r.timer = null; if (!closed) open(r.url); }, r.delay);
    r.timer.unref?.();
    r.delay = Math.min(r.delay * 2, 5 * 60_000);
  }
  function finish(id) {
    const q = queries.get(id);
    if (!q) return;
    queries.delete(id);
    clearTimeout(q.timer);
    for (const r of relays.values()) if (r.up) { try { r.ws.send(JSON.stringify(["CLOSE", id])); } catch { /* gone */ } }
    q.resolve(q.events);
  }
  function settle(id, url, ok, why) {
    const w = waiting.get(id);
    if (!w) return;
    if (ok) w.ok.push(url); else w.failed.push(`${url}: ${why ?? "refused"}`);
    if (--w.left <= 0) { waiting.delete(id); w.resolve({ ok: w.ok, failed: w.failed }); }
  }

  for (const url of urls) open(url);
  return {
    subscribe(id, filters) {
      subs.set(id, filters);
      for (const r of relays.values()) if (r.up) r.ws.send(JSON.stringify(["REQ", id, ...filters]));
    },
    publish(ev) {
      const up = [...relays.values()].filter((r) => r.up);
      if (!up.length) return Promise.resolve({ ok: [], failed: ["no relay is connected"] });
      return new Promise((resolve) => {
        const w = { resolve, ok: [], failed: [], left: up.length };
        waiting.set(ev.id, w);
        for (const r of up) r.ws.send(JSON.stringify(["EVENT", ev]));
        setTimeout(() => {
          if (!waiting.has(ev.id)) return;
          waiting.delete(ev.id);
          resolve({ ok: w.ok, failed: [...w.failed, ...(w.left ? [`${w.left} relay(s) did not answer`] : [])] });
        }, 8000).unref?.();
      });
    },
    // What the open relays have for the filters, once: the raw events (unchecked — the caller checks each).
    query(filters, { wait = 8000 } = {}) {
      const up = [...relays.values()].filter((r) => r.up);
      if (!up.length) return Promise.resolve([]);
      const id = `ask-${++asks}`;
      return new Promise((resolve) => {
        const q = { events: [], left: up.length, resolve, timer: setTimeout(() => finish(id), wait) };
        q.timer.unref?.();
        queries.set(id, q);
        // A relay that closes under the send counts as one that answered nothing.
        for (const r of up) { try { r.ws.send(JSON.stringify(["REQ", id, ...filters])); } catch { q.left--; } }
        if (q.left <= 0) finish(id);
      });
    },
    status: () => [...relays.values()].map((r) => ({ url: r.url, up: r.up })),
    close() {
      closed = true;
      for (const r of relays.values()) { clearTimeout(r.timer); try { r.ws?.close(); } catch { /* gone */ } }
    },
  };
}
