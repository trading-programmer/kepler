// The owner talks with the assistant, and one of their sessions knows better. What each session is at comes with every turn
// (block); a question goes to the one that knows (ask: read in its transcript first, which costs it nothing, asked itself only
// where that does not say); a word of theirs for its work is passed on (tell); and "put me through" (connect) has what they
// say aloud go to the session word for word and its spoken words come back, until they hang up. Put through for good, that holds
// for hours: their calling the assistant by its name goes there too, and what the session says later, on its own, reaches the
// place as well (watch, carry). A session of the owner's
// other Kepler takes the same way: that one does its half (serve, assistant/keplers/net.js).

import { deleteMeta, getMeta, setMeta } from "../core/db.js";
import { getConfig } from "../core/config.js";
import { assistantName, ownerFirstName } from "../core/identity.js";
import { phrase } from "../core/i18n.js";
import { heardPart } from "./heardAnswer.js";
import { isBorrowed } from "./keplers/voice.js";
import { keplers } from "./keplers/current.js";
import { NOTHING_IRREVERSIBLE, talked, talkTaken } from "./operator.js";
import { aside } from "./sessionAside.js";
import * as sessions from "./sessionHost.js";
import { pickSession, sessionsOf } from "./sessionList.js";

const LISTED = 12, ASLEEP_MS = 3 * 86_400_000; // the block: so many, and one asleep only for so long
const FRESH_MS = 30_000, FIRST_LOOK_MS = 1_500; // another Kepler's list: so old at most, and so long a turn waits for the first
const ANSWER_MS = 90_000, READ_MS = 60_000;     // a session asked itself, and its transcript read first
const LINE_MS = 5 * 60_000, SPOKEN_MS = 3 * 60_000; // put through: over after so long without a word; "aloud" means just now
const RETRY_MS = 5_000, DOWN_MS = 10 * 60_000; // for good: a session not reached is tried again, and given up after so long
const AFTER_MS = 7_000, SILENT_MS = 45_000, ALIVE_MS = 10_000; // it said something and works on; it says nothing; a sign of life

const PHRASES = {
  en: { back: "You have me again.", still: "It is still at it. I'll tell you when it is done.", gone: "I could not get through: {error}", down: "I can't reach it right now. I hold the line, try again in a moment, or say back." },
  de: { back: "Da bin ich wieder.", still: "Die ist noch dran. Ich sag dir Bescheid, wenn sie fertig ist.", gone: "Ich komm da nicht durch: {error}", down: "Ich erreich sie grad nicht. Ich halt die Leitung, versuch's gleich nochmal, oder sag zurück." },
};
// "Back to Jarvis", "hang up": alone, or with a filler before it.
const HANG_UP = /^(?:(?:ok(?:ay)?|gut|danke|so|thanks|good|well)[,.!]*\s+)*(?:(?:wieder\s+)?zurück(?:\s+(?:zu[mr]?|an)\s+\p{L}+)?|leg(?:\s+(?:bitte|wieder))*\s+auf|auflegen|(?:die\s+)?(?:verbindung|leitung)\s+(?:beenden|trennen)|beende\s+die\s+(?:verbindung|leitung)|(?:go\s+)?back(?:\s+to\s+\p{L}+)?|hang\s+up)(?:\s+(?:bitte|please))?[.!]*$/iu;

// Where the owner can be put through: in a room, this Kepler's or another one's ("room:…", "<kepler>:room:…"). On the phone, at
// the PC and in VS Code what they say is always the assistant's: there a session has a page of its own to talk to, and a
// question about the weather would end up in one that works without asking (2026-12-25).
export const isRoom = (place) => /(^|:)room:/.test(place ?? "");

const theirs = () => `${ownerFirstName()} said it to ${assistantName()}, aloud`;
const askContext = () => `[${assistantName()} passes on a question: ${theirs()}, and waits for the answer now. Answer it at once in a few spoken sentences — through say if you are in the middle of work, else as your last words — and go on with your work. It is no new task.]`;
const tellContext = () => `[${assistantName()} passes this on: ${theirs()}, and it is about your work. It counts as if typed here; ${ownerFirstName()} hears nothing of your answer. Take it into what you do; where nothing follows from it now, one sentence is enough. ${NOTHING_IRREVERSIBLE}]`;

// host: assistant/sessionHost.js; consult(key, question) → { known, answer } (sessionAside.js); follow, taken: the end of what
// runs on after a talk is reported, or no longer (operator.js); net(): the other Keplers, or null; me(): this one's id;
// store: the line put through for good, over a restart: { get(), set(line | null) }; notice(text): tells the owner what no
// place took (its room is not there).
export function createSessionTalk({ host, consult, follow = () => {}, taken = () => {}, net = () => null, me = () => null, store = { get: () => null, set() {} }, notice = () => {}, now = Date.now, log = console, times = {} }) {
  const T = { answer: ANSWER_MS, after: AFTER_MS, silent: SILENT_MS, tick: 500, retry: RETRY_MS, down: DOWN_MS, ...times };
  const seen = new Map(); // another Kepler's id → { at, list, asking, why }
  let line = null;        // who the owner is put through to: { place, id, title, kepler, at, lasting }; lasting: with { stop, down: since when it is not reached, given: what a round has said, later: what waits for a round's end, round }
  const carriers = new Map(); // a place → what speaks there unasked (carry)
  let spoken = null;      // where they last spoke to the assistant: { place, at }

  // ── which there are ──
  async function there(k, sure) {
    let c = seen.get(k.id);
    if (!c) seen.set(k.id, c = { at: -Infinity, list: null, asking: null, why: null });
    if (now() - c.at > FRESH_MS) {
      c.asking ??= net().call(k.id, "sessions", {}, { firstMs: 8_000 })
        .then((r) => { c.list = (r.sessions ?? []).map((s) => ({ ...s, kepler: { id: k.id, name: k.name } })); c.why = null; }, (e) => { c.list = null; c.why = e.message; })
        .finally(() => { c.at = now(); c.asking = null; });
    }
    if (sure || !c.list) await Promise.race([c.asking, ...(sure ? [] : [new Promise((r) => { setTimeout(r, FIRST_LOOK_MS).unref?.(); })])]);
    return c.list ?? [];
  }
  const others = () => (net()?.all() ?? []).filter((k) => k.connected);
  const everywhere = async (sure = false) => [...sessionsOf(host), ...(await Promise.all(others().map((k) => there(k, sure)))).flat()];
  const find = async (want) => pickSession(await everywhere(true), want);
  const nameOf = (s) => `"${s.title}"${s.kepler ? ` on "${s.kepler.name}"` : ""}`;

  async function block() {
    const all = (await everywhere()).filter((s) => s.status !== "asleep" || now() - Date.parse(s.at) < ASLEEP_MS)
      .sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? ""))).slice(0, LISTED);
    if (!all.length) return "";
    const owner = ownerFirstName();
    return `=== ${owner.toUpperCase()}'S SESSIONS ===\nClaude sessions ${owner} works in, and what each is at:\n${all.map((s) => `- ${nameOf(s)}${s.repo ? ` in ${s.repo}` : ""}, ${s.status}${s.said ? `; ${owner} said to it last: "${s.said}"` : ""}${s.asks ? `; it waits for an answer to: ${s.asks}` : ""}`).join("\n")}\n`
      + `Each knows its work, and you do not: what ${owner} asks about something one of them works on goes to it (sessionAsk), however good an answer of your own you would have. What ${owner} decides or wants for its work goes to it too (sessionTell), or they would have to say it twice. `
      + `"Put me through" is sessionConnect, only when they say so, and only in a room. The rest stays yours: the time, the weather, the backlog, private things, a topic none of them is at.`;
  }

  // ── a question, a word ──
  // A session here, by its id, awake: never the assistant's own conversation.
  async function awake(id) {
    const s = sessionsOf(host).find((x) => x.id === id);
    if (!s) throw new Error("that session is not there any more");
    const m = host.list().find((x) => x.sessionId === id && x.status !== "ended") ?? await host.wake(id);
    return { ...s, key: m.key, speaker: m.speaker ?? null };
  }
  // What it says to a prompt: the first thing it says on purpose, else the last words of its turn. null: nothing in time.
  function wordsAfter(key, sentId, ms) {
    return new Promise((resolve) => {
      const check = () => {
        const s = host.list().find((x) => x.key === key), items = !s || s.status === "ended" ? [] : host.itemsAfter(key, sentId);
        if (!s || s.status === "ended") return done(null);
        const said = items.find((i) => i.said && !i.streaming && i.text?.trim());
        if (said) return done(said.text.trim());
        if (s.status === "idle" && items.some((i) => i.kind === "result")) done(items.filter((i) => i.kind === "text" && i.text?.trim()).at(-1)?.text.trim() ?? null);
      };
      const stop = host.onChange((of, event) => { if (of === key && event !== "delta") queueMicrotask(check); }), late = setTimeout(() => done(null), ms);
      const done = (r) => { stop(); clearTimeout(late); resolve(r); };
    });
  }
  async function askHere({ id, question }) {
    const s = await awake(id), read = await consult(s.key, question);
    if (read.known) return { answer: read.answer };
    if (s.asks) return { answer: read.answer, waits: s.asks }; // it takes nothing in before its own question is answered
    const words = await wordsAfter(s.key, host.send(s.key, question, { from: "kepler", voice: "none", context: askContext() }), T.answer);
    return words ? { answer: heardPart(words).text.trim() } : { answer: read.answer, late: true };
  }
  async function tellHere({ id, text }) {
    const s = await awake(id);
    host.send(s.key, text, { from: "kepler", voice: "none", context: tellContext() });
    return { was: s.status };
  }
  const half = (s, does, input, mine, ms) => (s.kepler ? net().call(s.kepler.id, does, { ...input, id: s.id }, { firstMs: ms }) : mine({ ...input, id: s.id }));

  // ── put through ──
  // One thing the owner says to it, as if typed there, and what it says to that: part({ speaker }), part({ text }) as it
  // comes, part({ said }) where a sentence ends, part({ alive }) meanwhile. → { more }: it works on; { silent }: without a word.
  async function talkHere({ id, text, lasting = false, origin }, { part, signal }) {
    const s = await awake(id), key = s.key;
    part({ speaker: s.speaker });
    const before = new Set(host.itemsAfter(key, null).map((i) => i.id)), texts = new Map();
    taken(key);
    const sentId = host.send(key, text, { voice: "elsewhere" });
    return new Promise((resolve) => {
      let last = now(), alive = last, any = false;
      const give = (t, whole) => {
        // Not the start of a line that may turn out to be the three dashes, a table or code (heardAnswer.js).
        const said = t.said ? t.text : heardPart(t.text).text, ready = whole ? said : said.replace(/(?:^|\n)[ \t]*(?:[-`|][^\n]*)?$/, "");
        if (ready.length > t.out) { part({ id: t.id, text: ready.slice(t.out) }); t.out = ready.length; any = true; last = now(); }
        if (whole && !t.over) { t.over = true; if (t.out) part({ said: true }); }
      };
      const done = (r) => {
        stop(); clearInterval(tick); signal?.removeEventListener("abort", left);
        if (r.more && !signal?.aborted && !lasting) follow({ key, title: s.title, task: text, sentId, origin });
        resolve(r);
      };
      const left = () => done({ more: true });
      const check = () => {
        const m = host.list().find((x) => x.key === key);
        if (!m || m.status === "ended") return done({ ended: true });
        if (m.status === "idle" && host.itemsAfter(key, sentId).some((i) => i.kind === "result")) done({ more: !!host.inBackground(key) });
      };
      const stop = host.onChange((of, event, d) => {
        if (of !== key) return;
        if (event === "delta") { const t = texts.get(d.id); if (t && !t.over) { t.text += d.text; give(t, false); } return; }
        if (event === "item" && d.kind === "text" && !before.has(d.id)) {
          const t = texts.get(d.id) ?? { id: d.id, out: 0, over: false };
          texts.set(d.id, Object.assign(t, { text: d.text ?? "", said: !!d.said }));
          if (!t.over) give(t, !d.streaming);
        } else if (event === "item" && d.kind === "ask" && d.state === "open" && !before.has(d.id)) {
          part({ id: d.id, text: sessionsOf(host).find((x) => x.id === id)?.asks ?? "" }); part({ said: true });
          done({ asks: true });
          return;
        }
        queueMicrotask(check);
      });
      const tick = setInterval(() => {
        if (now() - alive >= ALIVE_MS) { alive = now(); part({ alive: true }); }
        if (any ? now() - last > T.after && ![...texts.values()].some((t) => !t.over) : now() - last > T.silent) done({ more: true, silent: !any });
      }, T.tick);
      if (signal?.aborted) left(); else signal?.addEventListener("abort", left);
    });
  }
  // Put through for good: all it says for the owner from now on, whole texts, those of a round too (the asking side has
  // them), until the asking side leaves. off: the line is over, it is heard at its own page again.
  async function watchHere({ id, off = false }, { part, signal } = {}) {
    const here = () => host.list().find((x) => x.sessionId === id && x.status !== "ended");
    if (!sessionsOf(host).some((x) => x.id === id)) throw new Error("that session is not there any more");
    if (off) { const s = here(); if (s) host.setAway(s.key, false); return {}; }
    let key = null, before = null;
    const attach = () => { // it may sleep now, or be woken later
      const s = here();
      if (!s || s.key === key) return;
      key = s.key;
      before = new Set(host.itemsAfter(key, null).filter((i) => !i.streaming).map((i) => i.id));
      host.setAway(key, true);
    };
    attach();
    return new Promise((resolve) => {
      const stop = host.onChange((of, event, d) => {
        attach();
        if (of !== key || event !== "item" || before.has(d.id) || d.streaming) return;
        // What is typed at a page is answered there, what another Kepler's session asks goes to that one.
        if (!d.hush || (d.hush === "text" && !d.said)) return;
        const text = d.kind === "text" && (d.said || d.heard) ? (d.said ? d.text : heardPart(d.text).text).trim() : d.kind === "ask" && d.state === "open" ? sessionsOf(host).find((x) => x.id === id)?.asks ?? "" : "";
        if (!text) return;
        before.add(d.id);
        part({ id: d.id, text, speaker: here()?.speaker ?? null });
      });
      const alive = setInterval(() => { attach(); part({ alive: true }); }, ALIVE_MS);
      signal.addEventListener("abort", () => { stop(); clearInterval(alive); resolve({}); }, { once: true });
    });
  }
  // This side of it: what it says on its own is spoken where the owner is, one after the other, and tells them it is the session.
  function watch(l) {
    const quit = new AbortController();
    l.stop = () => { l.over = true; quit.abort(); };
    Object.assign(l, { given: new Set(), later: [], round: 0, down: null });
    const got = (p) => { l.down = null; if (p.text) { l.later.push(p); deliver(l); } };
    (async () => {
      while (!l.over) {
        try {
          if (!l.kepler) await watchHere({ id: l.id }, { part: got, signal: quit.signal });
          else {
            const s = net()?.stream(l.kepler.id, "sessionWatch", { id: l.id }, { firstMs: ALIVE_MS * 2, nextMs: ALIVE_MS * 3 });
            if (!s) throw new Error("the other Keplers are not on yet");
            const leave = () => { s.return(); };
            quit.signal.addEventListener("abort", leave, { once: true });
            try { for await (const p of s) got(p); } finally { quit.signal.removeEventListener("abort", leave); }
          }
        } catch (e) {
          l.down ??= now();
          if (/not there any more/.test(e.message) || now() - l.down > T.down) { log.warn(`[talk] the line to ${nameOf(l)} is given up: ${e.message}`); if (line === l) drop(); return; }
        }
        if (!l.over) await new Promise((r) => { setTimeout(r, T.retry).unref?.(); });
      }
    })();
  }
  async function deliver(l) {
    if (l.round || l.speaking) return; // a round runs: it says it, or it follows
    l.speaking = true;
    try {
      while (l.later.length && !l.round && !l.over) {
        const p = l.later.shift();
        if (l.given.has(p.id)) continue;
        l.given.add(p.id);
        const taken = await Promise.resolve(carriers.get(l.place)?.({ session: l.title, kepler: l.kepler?.name ?? null, speaker: voiceOf(l, p.speaker), text: p.text })).catch((e) => { log.warn(`[talk] ${l.place} did not say it: ${e.message}`); return false; });
        if (taken) l.at = now(); else await notice(`${l.title}: ${p.text}`);
      }
    } finally { l.speaking = false; }
  }
  const kept = (l) => ({ place: l.place, id: l.id, title: l.title, kepler: l.kepler, lasting: true });
  function drop() {
    const l = line;
    line = null;
    if (!l?.lasting) return;
    l.stop();
    store.set(null);
    Promise.resolve(l.kepler ? net()?.call(l.kepler.id, "sessionWatch", { id: l.id, off: true }) : watchHere({ id: l.id, off: true })).catch((e) => log.warn(`[talk] ${nameOf(l)} does not know the line is over: ${e.message}`));
  }
  function hold(l) { if (line) drop(); line = l; if (l.lasting) { store.set(kept(l)); watch(l); } }

  // Its voice, as this Kepler can speak it: another one's session has a voice there, or borrows one from here.
  const voiceOf = (l, speaker = null) => {
    if (!l.kepler) return speaker;
    if (isBorrowed(speaker)) { const [id, ...voice] = speaker.split(":").slice(1); return id === me() && voice.length ? voice.join(":") : `kepler:${l.kepler.id}`; }
    return `kepler:${l.kepler.id}${speaker ? `:${speaker}` : ""}`;
  };
  async function say(l, text, { origin, onLine, onText, onSaid, signal } = {}) {
    let whole = "";
    const part = (p) => {
      if ("speaker" in p) onLine?.({ session: l.title, kepler: l.kepler?.name ?? null, speaker: voiceOf(l, p.speaker), lasting: !!l.lasting });
      if (p.id) l.given?.add(p.id);
      if (p.text) { whole += p.text; onText?.(p.text); }
      if (p.said) { whole += "\n\n"; onSaid?.(); }
    };
    let r;
    l.round = (l.round ?? 0) + 1;
    try { if (l.kepler) {
      const s = net().stream(l.kepler.id, "sessionTalk", { id: l.id, text, lasting: !!l.lasting, origin }, { firstMs: 60_000, nextMs: ALIVE_MS * 3 });
      const stop = () => { s.return(); };
      signal?.addEventListener("abort", stop);
      try { for (;;) { const { done, value } = await s.next(); if (done) { r = value ?? {}; break; } part(value); } } finally { signal?.removeEventListener("abort", stop); }
    } else r = await talkHere({ id: l.id, text, lasting: !!l.lasting, origin }, { part, signal }); } finally { l.round--; }
    l.down = null;
    if (l.lasting && line === l) deliver(l);
    if (line === l) l.at = now();
    if (r.silent) { const t = phrase(PHRASES, "still"); onText?.(t); onSaid?.(); whole += t; }
    return { text: whole.trim(), more: !!r.more };
  }

  return {
    block,
    async ask(want, question) { const s = await find(want); return { session: nameOf(s), ...await half(s, "sessionAsk", { question }, askHere, READ_MS + T.answer) }; },
    async tell(want, text) { const s = await find(want); return { session: nameOf(s), ...await half(s, "sessionTell", { text }, tellHere, 60_000) }; },
    // The owner speaks to the assistant there: where "put me through" holds from then on.
    spokenAt(place) { spoken = { place: place ?? null, at: now() }; },
    async connect(want, { lasting = false } = {}) {
      if (!spoken || !isRoom(spoken.place) || now() - spoken.at > SPOKEN_MS) throw new Error("that is for a talk in a room: anywhere else they open the session's own tab, and can talk to it there");
      const s = await find(want);
      hold({ place: spoken.place, id: s.id, title: s.title, kepler: s.kepler ?? null, at: now(), lasting: !!lasting });
      log.info(`[talk] put through to ${nameOf(s)}${lasting ? " for good" : ""}`);
      return { session: nameOf(s), asks: s.asks ?? null };
    },
    // Who hears what is said at a place, or null: the assistant. fresh: it was called by its name just now, so it is meant.
    through(place, { fresh = false } = {}) {
      if (!line || line.place !== (place ?? null)) return null;
      if (!line.lasting && (fresh || now() - line.at > LINE_MS)) line = null;
      return line;
    },
    // The words that end it → what of them is for the assistant ("Jarvis, how late is it?"), "" for none; null: they are the session's.
    leaves(text) {
      const t = String(text ?? "").trim(), name = assistantName();
      if (HANG_UP.test(t)) return "";
      const called = new RegExp(`^(?:hey |hallo |ok(?:ay)? )?${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b[,.!]*\\s*`, "iu").exec(t);
      const rest = called ? t.slice(called[0].length) : null;
      return rest !== null && HANG_UP.test(rest) ? "" : rest;
    },
    // rest: what else they said, for the assistant: put through for good, that ends nothing.
    hangUp(rest = "") { if (!(line?.lasting && rest)) drop(); return phrase(PHRASES, "back"); },
    failed(e) {
      if (line?.lasting && !/not there any more/.test(e.message)) { line.down ??= now(); return phrase(PHRASES, "down"); }
      drop();
      return phrase(PHRASES, "gone", { error: e.message });
    },
    // A place that speaks unasked: speak({ session, kepler, speaker, text }) → whether it was said. Returns the end of that.
    carry(place, speak) { carriers.set(place, speak); return () => { if (carriers.get(place) === speak) carriers.delete(place); }; },
    // The line put through for good, up again after a restart.
    resume() { const l = store.get(); if (isRoom(l?.place) && !line) hold({ ...l, at: now() }); },
    say, voiceOf,
    serve: { sessionAsk: askHere, sessionTell: tellHere, sessionTalk: talkHere, sessionWatch: watchHere },
  };
}

const LINE = "talk.line";
export const sessionTalk = createSessionTalk({
  host: sessions, consult: (key, question) => aside.consult(key, question), follow: talked, taken: talkTaken,
  net: keplers, me: () => getMeta("keplers.id"),
  store: { get: () => JSON.parse(getMeta(LINE) ?? "null"), set: (l) => { if (l) setMeta(LINE, JSON.stringify(l)); else deleteMeta(LINE); } },
  notice: async (message) => (await import("./proactiveDispatcher.js")).pushDone({ message, severity: "high", sources: ["session"], triggerSource: "session-talk", origin: "pc", cfg: getConfig() }),
});
if (!process.env.NODE_TEST_CONTEXT) sessionTalk.resume();
