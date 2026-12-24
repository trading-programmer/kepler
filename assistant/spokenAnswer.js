// An answer said aloud while it is still being written — the assistant's, as a session's voice says it (sessionReadout.js
// asWritten): one way for the PC, the phone and the rooms.

import { createTalk } from "./sessionReadout.js";
import { speaksInPieces, synthesizeParts } from "./tts.js";

const MS_PER_CHAR = 65; // about how fast the voices speak

// A text that grows: { text, ended } whenever there is more of it.
function growing() {
  let text = "", ended = false, wake = null;
  const more = () => { wake?.(); wake = null; };
  return {
    add(t) { text += t; more(); },
    end() { ended = true; more(); },
    async* [Symbol.asyncIterator]() {
      for (let seen = 0; ;) {
        if (!ended && text.length === seen) { await new Promise((r) => { wake = r; }); continue; }
        const now = { text, ended };
        seen = text.length;
        yield now;
        if (now.ended) return;
      }
    },
  };
}

// write(t): more of the answer. pause(): what is there is said now, whether a sentence ends there or not (a tool call
// follows, another voice goes on). say(text): that, in its turn. done(): resolves once all of it is said.
// turn: the same for all of the answer, which stays with one voice; speaker(): whose, null: the one of the settings; heard(text,
// ended) → { text, over }: what of it is said (sessionReadout.js asWritten); unspoken(): nothing is said any more — what is
// left goes to onText(text).
// onAudio({ audio, text, ms }): each piece of its sound, base64, the text with its first; ms: about how long the text takes,
// where its sound comes in more than one. speak, inPieces: a test's stand-ins.
export function createSpokenAnswer({ turn, speaker = () => null, heard, unspoken = () => false, onText, onAudio, onError, speak = synthesizeParts, inPieces = speaksInPieces }) {
  const { asWritten } = createTalk({
    inPieces,
    speak: async function* (text, { speaker: who }) {
      if (unspoken()) { onText(text); return; }
      try {
        for await (const audio of speak({ text, turn, speaker: who, quiet: true })) {
          if (unspoken()) return; // its text is out: the rest of the sentence is not made
          yield audio;
        }
      } catch (e) { onError(e); }
    },
  });
  let open = null, all = Promise.resolve();
  const aloud = (written) => {
    all = all.then(async () => {
      const who = speaker() ?? undefined;
      for await (const { audio, text } of asWritten(written, { speaker: who, turn, heard })) onAudio({ audio, text, ...(text && inPieces(who) && { ms: text.length * MS_PER_CHAR }) });
    });
  };
  const pause = () => { open?.end(); open = null; };
  return {
    write(t) {
      if (!open && !t.trim()) return;
      if (!open) aloud(open = growing());
      open.add(t);
    },
    pause,
    say(text) { pause(); aloud([{ text, ended: true }]); },
    done() { pause(); return all; },
  };
}
