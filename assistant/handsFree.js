// assistant/handsFree.js — hands-free in a session (the chat's voice bar, media/voice.js): the page's microphone stays
// open and sends its audio here as it comes; Silero VAD (assistant/sttLocal.js) says when the owner speaks, each stretch
// is transcribed offline, and once they have been quiet for END_MS what they said goes into the session — later when it
// sounds unfinished (assistant/turnEnd.js) —, more words after that are the next message. Where the owner's voice is learned, only it counts (assistant/ownerVoice.js). A lone word is a command: "Ruhe" cuts the voice off, "Stop" stops the turn. One
// microphone at a time: hands-free on in another session takes it over.
//
// The page posts a piece of 16 kHz 16-bit mono audio every ~200 ms and takes what happened since from the answer:
//   { type: "maybe" }           something while its own voice plays, the owner or its echo: the page lowers it,
//                               once: where the echo comes through, it stays loud until the words tell
//   { type: "echo" }            … it was the echo: as loud as before
//   { type: "speech" }          the owner began to speak: the page stops its voice at once
//   { type: "text", text }      their words so far
//   { type: "sent", text }      … went into the session
//   { type: "quiet" | "stop" }  the command, done here (stop) or by the page (quiet)
//   { type: "nothing" }         no words in it, or Kepler's own voice out of the speakers
//   { type: "error", error }

import { createSegmenter, segmentPauseMs, MIN_SPEECH_MS, RATE } from "./sttLive.js";
import { offlineStt, VAD_FRAME } from "./sttLocal.js";
import { transcribeSegment } from "./stt.js";
import { joinSegment } from "./sttCorrect.js";
import { ownerVoice, createOwnerGate, join, speechOf } from "./ownerVoice.js";
import { createTurnEnd } from "./turnEnd.js";
import { language } from "../core/identity.js";

const FRAME_MS = (VAD_FRAME * 1000) / RATE; // 32
export const END_MS = 2000;       // quiet for this long: the message is over …
const OPEN_MS = 30_000;           // … or this long in the middle of a thought: the owner goes on when they know how …
const JUDGE_MS = 5000;            // … or this long while nobody has said which of the two it is
const WHOLE_S = 15;               // what was said is recognized again as a whole with each stretch, as long as it is no longer: words said one by one make no sense alone
const ONSET_MS = 96;              // speech this long (the VAD waited 100 ms already) is the owner speaking
const PEEK_MS = 640;              // over Kepler's voice this much of it is recognized to tell the two apart, again with as much more …
const HUSH_MS = 160;              // … or what there is of it once it pauses this long: "Ruhe" is short
const BREATH_MS = 320;            // quiet for this long between two words: somebody else may have said the second
const SURE_MS = 10_000;           // speech longer than this is no order
const LEAD_MS = 500;              // with this much from before it, for the first word
const GONE_MS = 10_000;           // no audio for this long: the page is gone
const LATE_MS = 3000;             // what the voice said before its present text may echo this long into it (the room, the network, the voice filter)
const ECHO_LIKE = 0.68;           // its letters run this close to a stretch of what the voice says: its echo (echoes measured 0.76 and up, replies 0.58 at most)
const COMMANDS = {
  quiet: ["ruhe", "stumm", "still", "quiet", "mute", "silence"],
  stop: ["stop", "stopp", "abbrechen", "cancel", "abort"],
};
// So short a thing said over the voice is a reply when one of these is in it, else a "Ruhe" misheard. In the owner's
// language only: a "Ruhe" comes out as English more often than not.
const REPLIES = {
  de: ["ja", "nein", "doch", "ok", "okay", "gut", "klar", "genau", "stimmt", "danke", "bitte", "weiter", "los", "mach", "warte", "moment", "was", "wie", "warum", "wieso", "wer", "wo", "wann", "eins", "zwei", "drei"],
  en: ["yes", "no", "ok", "okay", "sure", "right", "thanks", "please", "next", "continue", "go", "wait", "what", "how", "why", "who", "where", "when", "one", "two", "three"],
};
const fail = (status, message) => Object.assign(new Error(message), { status });
const words = (t) => String(t ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

// A single word that is a command, else null. over: said over Kepler's voice, where a word close to "Ruhe" is that (on its
// own it is heard as "Rue"); stop has to be right.
export function commandOf(text, over = false) {
  const w = words(text);
  if (w.length !== 1) return null;
  return Object.keys(COMMANDS).find((c) => COMMANDS[c].includes(w[0])) ?? (over && COMMANDS.quiet.some((q) => distance(w[0], q) < 2) ? "quiet" : null);
}
// What was said over the voice and ended it, one or two words and no reply: "Ruhe" alone is hardly ever recognized as that
// (24 recordings of stock voices: once; else "Cool", "Oh", "Yeah"), and nothing of it is worth a message.
export function isHush(text, lang = language()) {
  const w = words(text), replies = REPLIES[lang] ?? REPLIES.en;
  return w.length > 0 && w.length < 3 && !w.some((x) => replies.includes(x));
}
// Whether what was heard is the voice's own words. By letters, not words: an echo is misheard and cut elsewhere ("ist intern
// ein Hochdruckpulanlader" for "ist im Kern eine Hochdruck-Brühanlage"), and a reply takes up its words. One
// or two words are its own as such only ("nein" is in "in einem" too).
export function isEcho(text, said) {
  const w = words(text);
  if (w.length < 3) return w.length > 0 && !foreign(text, said).length;
  return likeness(w.join(""), words(said).join("")) >= ECHO_LIKE;
}
// How close a comes to its best stretch of b, 0 to 1.
function likeness(a, b) {
  let row = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) row = steps(a, b, i, row, i);
  return 1 - Math.min(...row) / a.length;
}
// The next row of the edit distance's table, its first cell given.
function steps(a, b, i, row, first) {
  const next = [first];
  for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return next;
}
function joined(parts) {
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return all;
}
// The words of it the voice did not say.
function foreign(text, said) {
  const of = [...new Set(words(said))];
  return words(text).filter((x) => !of.some((y) => alike(x, y)));
}
function alike(a, b) {
  if (a === b) return true;
  const most = Math.floor(Math.max(a.length, b.length) / 3);
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > most) return false;
  return distance(a, b) <= most;
}
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) row = steps(a, b, i, row, i);
  return row[b.length];
}

// send(key, text, client, { began, sure() }): when they began to say it, and whether that was the owner's voice (surely). interrupt(key): the session's (assistant/sessionHost.js); onTaken(key): another session has the
// microphone now; owner: whose voice counts; turnEnd: whether they are done; engine, transcribe, pauseMs, endMs, now: a test's own.
export function createHandsFree({ send, interrupt, onTaken = () => {}, owner = ownerVoice(), turnEnd = createTurnEnd(), engine = offlineStt, transcribe = transcribeSegment, pauseMs = segmentPauseMs, endMs = END_MS, now = Date.now } = {}) {
  let mic = null; // { id, key, client, … }: the one microphone open
  const spoken = new Map(); // key → [{ text, until }]: what Kepler's voice says in the session, and what it said just before (until: when the next text came)

  // Whether all of it was the owner's voice, for what only they may say: each piece between two pauses by itself, more strictly than what is
  // heard, where a short word goes with the one before it. true; false: another's, or too short to tell; "none": nobody's voice
  // is known; "failed".
  async function surely(pieces, ms) {
    if (!owner.on()) return "none";
    const said = pieces.filter((p) => p.length * FRAME_MS >= ONSET_MS);
    if (!said.length || ms > SURE_MS) return false;
    try {
      for (const p of said) if (!(await owner.surely(join(p), p.length * FRAME_MS))) return false;
      return true;
    } catch (e) { console.warn(`[hands-free] whose voice that was is not known: ${e.message}`); return "failed"; }
  }

  // Rejects when offline recognition cannot run here (no model): said when it is switched on.
  async function open(key, { id, client }) {
    await Promise.all([engine().warm(), owner.on() && owner.warm()]);
    if (mic && mic.key !== key) onTaken(mic.key);
    const vad = engine().vad(), m = { id, key, client, at: now(), events: [], text: "", parts: [], whole: null, before: "", judged: "", open: false, run: 0, silent: 0, heard: false, speaking: false, over: false, sure: false, frames: [], peeking: false, leaks: false, looked: 0, spoke: 0, word: "", turn: 0, began: 0, pieces: [[]], voiced: 0, chain: Promise.resolve(), pending: 0 };
    const tell = (e) => { if (mic === m) m.events.push(e); };
    const reset = () => { Object.assign(m, { text: "", parts: [], whole: null, before: "", judged: "", open: false, heard: false, over: false, sure: false, run: 0, silent: 0, frames: [], word: "", pieces: [[]], voiced: 0, turn: m.turn + 1 }); };
    const sure = () => { m.sure = true; turnEnd.open(); tell({ type: "speech" }); };
    // What the voice said while this was being said: its text, and the one before where the two run into each other.
    const said = () => (spoken.get(key) ?? []).filter((s) => s.until === null || (m.heard ? m.began : now()) - s.until < LATE_MS).map((s) => s.text).join(" ");
    const theirs = (text) => words(text).length > 0 && !isEcho(text, said());
    // "Ruhe" counts as soon as it is said, "Stop" once nothing follows it.
    const command = (text) => commandOf(m.over ? foreign(text, said()).join(" ") : text, m.over);
    // Over Kepler's voice only words that are not its own are the owner's. The echo is dropped, so that what they say
    // into it does not drown in it; one strange word may be a misheard one of it: the next look tells.
    async function peek() {
      const frames = m.frames, upTo = frames.length, samples = new Float32Array(frames.length * VAD_FRAME);
      frames.forEach((f, i) => samples.set(f, i * VAD_FRAME));
      m.peeking = true;
      m.looked = upTo;
      try {
        const text = await transcribe(samples);
        if (m.frames !== frames || m.sure || !words(text).length) return;
        if (command(text) === "quiet") { reset(); segment(); tell({ type: "quiet" }); return; }
        if (command(text)) m.word = text; // so short that it may be no stretch of its own
        if (m.word || (theirs(text) && foreign(text, said()).length > 1)) sure();
        else if (!theirs(text)) {
          if (!m.leaks) tell({ type: "echo" });
          m.leaks = true;
          const from = Math.max(0, upTo - Math.round(LEAD_MS / FRAME_MS));
          m.frames = frames.slice(from);
          m.looked -= from;
          m.spoke -= from;
          segment(m.frames);
        }
      } catch (e) { tell({ type: "error", error: `Speech recognition: ${e.message}` }); } finally { m.peeking = false; m.peekAt = m.frames.length + PEEK_MS / FRAME_MS; }
    }

    // What they said, once they are quiet and every stretch of it is transcribed.
    function end() {
      const text = m.text.trim() || m.word, none = !words(text).length;
      const order = command(text) ?? (m.over && (none ? gate : isHush(text)) ? "quiet" : null); // the owner's for sure, whatever it was
      const { pieces, voiced: ms } = m, how = { began: m.began, sure: () => surely(pieces, ms) };
      reset();
      if (none && !order) { tell({ type: "nothing" }); return; }
      try {
        if (order === "stop") Promise.resolve(interrupt(key)).catch((e) => tell({ type: "error", error: e.message }));
        else if (!order) send(key, text, m.client, how);
        tell(order ? { type: order } : { type: "sent", text });
      } catch (e) { tell({ type: "error", error: e.message }); }
    }
    // judged is the text looked at, open whether something is missing from it, null until the answer comes, a second later
    // as a rule.
    const quietFor = () => (m.open === null ? JUDGE_MS : m.open ? OPEN_MS : endMs);
    const settled = () => { if (mic === m && m.heard && !m.pending && (m.silent >= quietFor() || command(m.text))) end(); };
    async function judge() {
      const { text } = m;
      if (!text || text === m.judged || command(text)) return;
      Object.assign(m, { judged: text, open: null });
      const done = await turnEnd.done(text).catch((e) => { console.warn(`[hands-free] whether it was all is not known: ${e.message}`); return null; });
      if (m.judged !== text) return;
      m.open = done === false;
      settled();
    }
    let begun = null; // frames a new segmenter begins with: speech already
    const segment = (frames = []) => { m.segmenter = segmenter(); begun = frames; for (const f of frames) m.segmenter.push(f); begun = null; };
    const segmenter = () => createSegmenter({
      pauseMs: pauseMs(),
      minMs: () => (m.parts.length ? ONSET_MS : MIN_SPEECH_MS), // a short word of a message begun
      vad(frame) {
        if (begun) return true;
        const speech = judged ?? vad.speech(frame);
        if (speech) {
          if (m.silent >= BREATH_MS) Object.assign(m, m.heard ? { pieces: [...m.pieces, []] } : { pieces: [[]], voiced: 0 });
          m.voiced += FRAME_MS;
          if (m.voiced <= SURE_MS) m.pieces.at(-1).push(frame);
        }
        m.run = speech ? m.run + FRAME_MS : 0;
        m.silent = speech ? 0 : m.silent + FRAME_MS;
        if (!m.sure) m.frames.push(frame);
        if (!m.heard && m.frames.length > (LEAD_MS + m.run) / FRAME_MS) m.frames.shift();
        if (!m.heard && m.run >= ONSET_MS) {
          m.heard = true;
          m.began = now();
          m.over = m.speaking;
          m.looked = 0;
          m.peekAt = m.frames.length + (PEEK_MS - m.run) / FRAME_MS;
          if (!m.over || gate) sure(); // the gate lets no echo through
          else if (!m.leaks) tell({ type: "maybe" });
        }
        if (speech) m.spoke = m.frames.length;
        if (m.over && !m.sure && !m.peeking && (speech ? m.frames.length >= m.peekAt : m.silent >= HUSH_MS && m.looked < m.spoke)) peek();
        return speech;
      },
      onSegment({ samples }) {
        m.pending++;
        if (m.parts.reduce((n, p) => n + p.length, samples.length) > WHOLE_S * RATE) m.parts = [];
        const parts = (m.parts = [...m.parts, samples]), { turn } = m;
        // More was said before its turn came: the next one hears this too.
        const overtaken = () => m.sure && m.parts.length > parts.length && m.parts[0] === parts[0];
        m.chain = m.chain.then(() => (m.turn !== turn || overtaken() ? null : transcribe(joined(parts)))).then((t) => {
          if (t === null || m.turn !== turn) return; // said and done: a "Ruhe" that counted already
          m.heard = true;
          if (m.over && !m.sure) {
            if (!command(t) && !theirs(t)) { m.parts = m.parts.filter((p) => !parts.includes(p)); return; }
            sure();
          }
          if (m.whole !== parts[0]) Object.assign(m, { whole: parts[0], before: m.text });
          m.text = joinSegment(m.before, t, language());
          if (m.text) tell({ type: "text", text: m.text });
        }, (e) => tell({ type: "error", error: `Speech recognition: ${e.message}` }))
          .then(() => { m.pending--; if (!m.pending) judge(); settled(); });
      },
    });
    segment();
    m.settled = settled;
    // Only the owner's voice: each frame waits for whose it is, someone else's comes on as silence.
    let judged = null, carry = new Float32Array(0), told = false;
    const voiced = speechOf(vad), gate = owner.on() ? createOwnerGate({
      owns: owner.owns,
      open: () => m.heard,
      out(frame, { speech, tag }) {
        if (mic !== m) return;
        judged = speech;
        m.speaking = tag;
        m.segmenter.push(frame);
        m.settled();
      },
      onError(e) { if (!told) tell({ type: "error", error: `The voice filter failed, everyone is heard now: ${e.message}` }); told = true; },
    }) : null;
    m.hear = (samples, speaking) => {
      if (!gate) { m.speaking = speaking; m.segmenter.push(samples); return; }
      const all = new Float32Array(carry.length + samples.length);
      all.set(carry);
      all.set(samples, carry.length);
      let at = 0;
      for (; at + VAD_FRAME <= all.length; at += VAD_FRAME) { const frame = all.slice(at, at + VAD_FRAME); gate.push(frame, voiced(frame), speaking); }
      carry = all.slice(at);
    };
    mic = m;
    turnEnd.open();
    return { id };
  }

  // A piece of audio (Int16 little-endian bytes); speaking: whether the page's voice plays. Answers what happened since.
  function push(key, id, pcm, { speaking = false } = {}) {
    if (!mic || mic.id !== id || mic.key !== key) throw fail(410, "Hands-free runs somewhere else now");
    const m = mic, n = pcm.length >> 1, samples = new Float32Array(n);
    for (let i = 0; i < n; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;
    m.at = now();
    m.hear(samples, speaking);
    m.settled();
    return { events: m.events.splice(0) };
  }

  return {
    open, push,
    close(id) { if (mic?.id === id) { mic = null; owner.release(); turnEnd.close(); } },
    // What Kepler's voice says in the session, against its echo: all of the text so far, again as it grows. Kept without a
    // microphone too: one switched on hears the rest of it.
    saying(key, text) {
      const t = now(), all = (spoken.get(key) ?? []).filter((s) => s.until === null || t - s.until < GONE_MS), last = all.find((s) => s.until === null);
      if (last && text.startsWith(last.text)) last.text = text;
      else { if (last) last.until = t; all.push({ text, until: null }); }
      spoken.set(key, all);
    },
    listening: () => (mic && now() - mic.at < GONE_MS ? mic.key : null),
    // Whether the owner is saying something there: from the first word until it is sent.
    talking: (key) => mic?.key === key && mic.sure,
  };
}
