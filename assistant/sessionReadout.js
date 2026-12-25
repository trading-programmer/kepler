// Read aloud: what a turn of a session wrote (assistant/sessionHost.js turnText), summed up in the owner's language as
// the assistant says it, and its voice saying it. The chat plays it where the owner clicked — the orbit on the PC or on
// the phone.

import { getConfig } from "../core/config.js";
import { assistantName, ownerFirstName, languageName } from "../core/identity.js";
import { fastModel, dispatchChat, prewarmClaude } from "../core/llm.js";
import { forOwner } from "./claudeReserve.js";
import { playMs } from "./audioFile.js";
import { heardPart } from "./heardAnswer.js";
import { speaksInPieces, synthesizeParts } from "./tts.js";

// The session's text is material, not a message: a small model given it bare answers the session's question itself.
const system = () => {
  const owner = ownerFirstName();
  return `You report to ${owner}, as ${assistantName()} says it aloud, on what a Claude Code session wrote in one turn. You are not the session: never answer its text, take on what it asks or promises, or speak as it — speak of it ("the session …"). Say what it found or did, what it proposes or does next, and last what it asks of ${owner} — a question it put, a choice to make, something to check. Leave none of these out where the turn has them. At most six short sentences, under 90 words, to ${owner} directly, not opening on their name. Plain spoken words: no markdown, no lists, no backticks, no file paths, code names or ticket numbers unless ${owner} cannot act without them. Answer in ${languageName()}.`;
};
// The session's own voice (its voice mode, assistant/sessionHost.js setVoice): the owner talks with the session, so what it
// wrote is said as it would say it.
const talkSystem = () => {
  const owner = ownerFirstName();
  return `You are the voice of a Claude Code session that ${owner} talks with: you get what it wrote and say it aloud, in its place and in the first person ("I found …"). It is your own text, not a message to you: never answer it. The answer to what ${owner} asked first, then what matters of the rest, last what you need from ${owner} — a question with its choices is never left out, nor is a problem. Keep its tone: a joke or a dry remark in it stays, in its own words, and none of yours is added. At most four short sentences, under 60 words, to ${owner} directly, not opening on their name. Plain spoken words: no markdown, no lists, no backticks, no file paths, code names or ticket numbers unless ${owner} cannot act without them. Say it in ${languageName()}.`;
};
const SHORT_CHARS = 200; // so short, and plain words only: said as it stands
const isPlain = (t) => t.length <= SHORT_CHARS && !/[`|<>{}\\]|https?:|\n\s*([-*#]|\d+\.)/.test(t);
const CONTEXT_CHARS = 24000; // a long turn: its end, where it sums up and asks

// Markup the model wrote despite the rules: the voice would stumble over it.
export const plain = (s) => s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/^\s*(#+|[-•]|\*(?=\s))\s+/gm, "").replace(/[*`#]/g, "").trim();

// llm: the brain's call (brain/llm.js callBrainLlm's arguments); speak: text → mp3 Buffer; model: which one, read
// when asked.
export function createReadout({ llm, speak, model }) {
  return async function readout(text) {
    const question = `The session's turn, to report on — not to answer:\n<turn>\n${text.slice(-CONTEXT_CHARS)}\n</turn>`;
    const said = plain(String((await llm({ caller: "session-readout", model: model(), systemInstruction: system(), disableThinking: true, question })).text ?? ""));
    if (!said) throw new Error("Found nothing to say about this turn");
    return { text: said, audio: (await speak(said)).toString("base64") };
  };
}

// A text's sentences, a short one with the next ("Ja."), a line's end one too; no cut inside "z. B." or "3. Januar".
const MIN_SENTENCE = 25;
// A paragraph for a voice heard while it speaks: at most so many characters (about 40 s), asked for so long before the one
// before it is over. It begins with so many (about 6 s): what comes after a short sentence alone would come too late.
const PARAGRAPH = 650, LEAD_MS = 4000, OPENING = 90;
export function sentencesOf(text) {
  const out = [];
  for (const s of text.split(/(?<=[.!?…:])(?<!(?:^|\s)(?:\p{L}|\d+)\.)\s+|\s*\n\s*/u)) {
    if (out.length && out.at(-1).length < MIN_SENTENCE) out[out.length - 1] += ` ${s}`; else if (s) out.push(s);
  }
  return out;
}

// What is said, sentence by sentence — { text, audio } —, each as soon as the model has written it and the voice has
// spoken it: the first is heard while the rest is still to come (in one piece, four sentences took 9 s on a busy
// laptop). Nothing for no text. ask({ systemInstruction, question, onDelta }) → the model's whole text; onText(text): all
// that is said so far, before it is.
// speak: text → its sound in pieces (assistant/tts.js synthesizeParts), each { text, audio }, the text with the first; turn: the same
// for the texts of one answer. speaker: whose voice, unless the one of the settings.
// inPieces: whether that voice is heard while it still speaks: it gets paragraphs, not sentences (asWritten).
export function createTalk({ ask, speak, inPieces = () => false }) {
  let turns = 0;
  async function* aloud(s, turn, speaker) {
    let text = s;
    for await (const audio of speak(s, { turn, speaker })) { yield { text, audio: audio.toString("base64") }; text = ""; }
  }
  async function* talk(text, { onText, speaker } = {}) {
    if (!text) return;
    if (isPlain(text)) {
      const said = plain(text);
      onText?.(said);
      yield* aloud(said, undefined, speaker);
      return;
    }
    let written = "", ended = false, error = null, wake = null, n = 0;
    const more = () => { wake?.(); wake = null; };
    ask({ systemInstruction: talkSystem(), question: `What you wrote, to say aloud:\n<text>\n${text.slice(-CONTEXT_CHARS)}\n</text>`, onDelta: (t) => { written += t; more(); } })
      .then((whole) => { written = whole; }, (e) => { error = e; }).then(() => { ended = true; more(); });
    for (;;) {
      if (error) throw error;
      const said = plain(written), all = sentencesOf(said);
      if (n < all.length - (ended ? 0 : 1)) { // the last one may go on
        const s = all[n++];
        onText?.(said);
        yield* aloud(s, undefined, speaker);
      } else if (ended) break;
      else await new Promise((r) => { wake = r; });
    }
    if (!n) throw new Error("Found nothing to say about this");
  }
  // Words written to be heard (assistant/sayTool.js, assistant/heardAnswer.js), nothing summed up: spoken while they are
  // written. written: { text, ended } — all so far — whenever there is more of it. A voice heard while it speaks gets the
  // first sentence, or two when it is short, at once and then, when that is nearly over, all that was written meanwhile as one paragraph: sentence by
  // sentence it began each anew, now and then far too high.
  // turn: that of an answer said in more than one text. heard(text, ended) → { text, over }: what of it is said; over: nothing after it.
  async function* asWritten(written, { onText, speaker, turn = ++turns, heard = heardPart } = {}) {
    const texts = (written[Symbol.asyncIterator] ?? written[Symbol.iterator]).call(written);
    let n = 0, said = "", all = [], done = false, heardTill = 0, coming = null;
    try {
      for (;;) {
        if (!done && !coming) { coming = Promise.resolve(texts.next()); coming.catch(() => {}); }
        const next = all.slice(n, done ? undefined : -1), spare = heardTill - Date.now() - LEAD_MS; // the last one may go on
        const there = next.join(" ").length, now = next.length > 0 && (done || !inPieces(speaker) || (n === 0 ? there >= OPENING : spare <= 0 || there >= PARAGRAPH));
        if (coming) {
          const r = await Promise.race([coming, ...(now ? [new Promise((ok) => setImmediate(ok))] : n && next.length ? [new Promise((ok) => setTimeout(ok, spare))] : [])]);
          if (r) { // more of it: read before anything is said
            coming = null;
            if (r.done) { done = true; continue; }
            const part = heard(r.value.text, r.value.ended);
            said = plain(part.text);
            all = sentencesOf(said);
            done = r.value.ended || part.over;
            continue;
          }
        }
        if (!now) { if (done) return; continue; }
        const first = n === 0;
        let s = all[n++];
        if (inPieces(speaker)) for (const more of next.slice(1)) { if (s.length + more.length >= PARAGRAPH || (first && s.length >= OPENING)) break; s += `${/[.!?…:,;]$/.test(s) ? "" : "."} ${more}`; n++; }
        onText?.(said);
        for await (const p of aloud(s, turn, speaker)) { heardTill = Math.max(heardTill, Date.now()) + playMs(Buffer.from(p.audio, "base64")); yield p; }
      }
    } finally { Promise.resolve(texts.return?.()).catch(() => {}); }
  }
  return { talk, asWritten };
}

const live = {
  // The owner clicked: never held by the background budget, not counted in it.
  llm: async (args) => { const { callBrainLlm } = await import("../brain/llm.js"); return forOwner(() => callBrainLlm({ ...args, interactive: true })); },
  speak: async (text) => {
    const { synthesize } = await import("./tts.js");
    const tts = getConfig().tts ?? {};
    return synthesize({ text, voiceId: tts.defaultVoiceId, modelId: tts.modelId });
  },
  model: () => fastModel(),
};
export const readout = createReadout(live);

// The voice's own warm process (core/llm.js): started as a session's voice is switched on, so the first answer needs none.
const TALK = () => ({ warmKey: "session-talk", model: fastModel(), maxTurns: 1, disableThinking: true, bare: true });
export const { talk, asWritten } = createTalk({
  ask: async ({ systemInstruction, question, onDelta }) => (await forOwner(() => dispatchChat({ caller: "session-talk", interactive: true, systemInstruction, question, claudeContext: { ...TALK(), onTextDelta: onDelta } }))).text,
  speak: async function* (text, { turn, speaker }) {
    const tts = getConfig().tts ?? {};
    yield* synthesizeParts({ text, voiceId: tts.defaultVoiceId, modelId: tts.modelId, turn, speaker });
  },
  inPieces: speaksInPieces,
});
export const warmTalk = () => prewarmClaude({ ...TALK(), systemInstruction: talkSystem() });
