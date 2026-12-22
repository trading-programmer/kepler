// assistant/handsFree.js — hands-free in a session (the chat's voice bar, media/voice.js): the page's microphone stays
// open and sends its audio here as it comes; Silero VAD (assistant/sttLocal.js) says when the owner speaks, each stretch
// is transcribed offline, and once they have been quiet for END_MS what they said goes into the session — more words
// after that are the next message. A lone word is a command: "Ruhe" cuts the voice off, "Stop" stops the turn. One
// microphone at a time: hands-free on in another session takes it over.
//
// The page posts a piece of 16 kHz 16-bit mono audio every ~200 ms and takes what happened since from the answer:
//   { type: "speech" }          the owner began to speak: the page stops its voice at once
//   { type: "text", text }      their words so far
//   { type: "sent", text }      … went into the session
//   { type: "quiet" | "stop" }  the command, done here (stop) or by the page (quiet)
//   { type: "nothing" }         no words in it, or Kepler's own voice out of the speakers
//   { type: "error", error }

import { createSegmenter, segmentPauseMs, RATE } from "./sttLive.js";
import { offlineStt, VAD_FRAME } from "./sttLocal.js";
import { transcribeSegment } from "./stt.js";
import { joinSegment } from "./sttCorrect.js";
import { language } from "../core/identity.js";

const FRAME_MS = (VAD_FRAME * 1000) / RATE; // 32
export const END_MS = 1500;       // quiet for this long: the message is over
const ONSET_MS = 96;              // speech this long (the VAD waited 100 ms already) is the owner speaking …
const ONSET_SPEAKING_MS = 256;    // … while Kepler's voice plays, a rest of it the page's echo cancelling left is shorter
const GONE_MS = 10_000;           // no audio for this long: the page is gone
const ECHO_SHARE = 0.7;           // this many of the words are what the voice was saying: its echo
const COMMANDS = {
  quiet: ["ruhe", "stumm", "still", "quiet", "mute", "silence"],
  stop: ["stop", "stopp", "abbrechen", "cancel", "abort"],
};
const fail = (status, message) => Object.assign(new Error(message), { status });
const words = (t) => String(t ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

// A single word that is a command, else null.
export function commandOf(text) {
  const w = words(text);
  return w.length === 1 ? Object.keys(COMMANDS).find((c) => COMMANDS[c].includes(w[0])) ?? null : null;
}
// Whether what was heard is the voice's own words.
export function isEcho(text, said) {
  const w = words(text), of = new Set(words(said));
  return w.length > 0 && w.filter((x) => of.has(x)).length / w.length >= ECHO_SHARE;
}

// send(key, text, client), interrupt(key): the session's (assistant/sessionHost.js); onTaken(key): another session has the
// microphone now; engine, transcribe, pauseMs, endMs, now: a test's own.
export function createHandsFree({ send, interrupt, onTaken = () => {}, engine = offlineStt, transcribe = transcribeSegment, pauseMs = segmentPauseMs, endMs = END_MS, now = Date.now } = {}) {
  let mic = null; // { id, key, client, … }: the one microphone open

  // Rejects when offline recognition cannot run here (no model): said when it is switched on.
  async function open(key, { id, client }) {
    await engine().warm();
    if (mic && mic.key !== key) onTaken(mic.key);
    const vad = engine().vad(), m = { id, key, client, at: now(), events: [], text: "", run: 0, silent: 0, heard: false, speaking: false, over: false, said: "", chain: Promise.resolve(), pending: 0 };
    const tell = (e) => { if (mic === m) m.events.push(e); };
    const reset = () => { Object.assign(m, { text: "", heard: false, over: false, run: 0, silent: 0 }); };
    // What they said, once they are quiet and every stretch of it is transcribed.
    function end() {
      const text = m.text.trim(), over = m.over;
      reset();
      const command = commandOf(text);
      if (!command && (!words(text).length || (over && isEcho(text, m.said)))) { tell({ type: "nothing" }); return; }
      try {
        if (command === "stop") Promise.resolve(interrupt(key)).catch((e) => tell({ type: "error", error: e.message }));
        else if (!command) send(key, text, m.client);
        tell(command ? { type: command } : { type: "sent", text });
      } catch (e) { tell({ type: "error", error: e.message }); }
    }
    const settled = () => { if (mic === m && m.heard && !m.pending && (m.silent >= endMs || commandOf(m.text))) end(); };
    const segmenter = createSegmenter({
      pauseMs: pauseMs(),
      vad(frame) {
        const speech = vad.speech(frame);
        m.run = speech ? m.run + FRAME_MS : 0;
        m.silent = speech ? 0 : m.silent + FRAME_MS;
        if (!m.heard && m.run >= (m.speaking ? ONSET_SPEAKING_MS : ONSET_MS)) { m.heard = true; m.over = m.speaking; tell({ type: "speech" }); }
        return speech;
      },
      onSegment({ samples }) {
        m.pending++;
        const job = transcribe(samples);
        m.chain = m.chain.then(() => job).then((t) => { m.text = joinSegment(m.text, t, language()); m.heard = true; if (m.text) tell({ type: "text", text: m.text }); }, (e) => tell({ type: "error", error: `Speech recognition: ${e.message}` }))
          .then(() => { m.pending--; settled(); });
      },
    });
    Object.assign(m, { segmenter, settled });
    mic = m;
    return { id };
  }

  // A piece of audio (Int16 little-endian bytes); speaking: whether the page's voice plays. Answers what happened since.
  function push(key, id, pcm, { speaking = false } = {}) {
    if (!mic || mic.id !== id || mic.key !== key) throw fail(410, "Hands-free runs somewhere else now");
    const m = mic, n = pcm.length >> 1, samples = new Float32Array(n);
    for (let i = 0; i < n; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;
    m.at = now();
    m.speaking = speaking;
    m.segmenter.push(samples);
    m.settled();
    return { events: m.events.splice(0) };
  }

  return {
    open, push,
    close(id) { if (mic?.id === id) mic = null; },
    // What Kepler's voice says in the session, against its echo.
    saying(key, text) { if (mic?.key === key) mic.said = text; },
    listening: () => (mic && now() - mic.at < GONE_MS ? mic.key : null),
  };
}
