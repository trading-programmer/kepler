// The talk on Kepler One: what was understood stands on the screen, and the assistant's voice comes out of it where the owner
// picked it as the speaker. The microphone is somewhere else as a rule, an ear in the room or the phone: each says what its
// talk is at (at, heard), and one that has the sound of the answer gives it here instead of playing it (voice).

import { assistantName, language } from "../../core/identity.js";
import { afterCall, shown, wayOf } from "./shown.js";

const SEEN_MS = 700, REMEMBERED_MS = 60_000; // a permission stood there so long before somebody can mean it, and is meant so long after
const LATE_MS = 3000;  // so much longer than its sound the page may take to say that it was played
const LEAD_MS = 250;   // until a television is heard, about

// tell(message): to the page in front; mic(): the microphone picked, { place }, or null; speaker(): "screen" or "mic"; on(): whether it is open;
// television(): whether it is on one.
export function createTalk({ tell, mic, speaker, on, television = () => false, now = Date.now }) {
  let turns = 0, stands = false, moved = false, any = false, open = null, lies = false; // whether an answer stands there; whether this turn only moved it; lies: a session's own words stand there while nobody speaks
  const cards = []; // the permissions that stood there: { id, from, till, whole: since when all of it was seen }
  const playing = new Map(); // turn → { done, timer }: answers the page still plays
  const here = (place) => on() && !!place && mic()?.place === place;

  const plain = (t) => t.replace(/\s+/g, " ").trim();
  function withAsk(text) {
    const at = open?.text ? plain(text).indexOf(plain(open.text)) : -1;
    return at < 0 ? shown(text) : { html: `${at ? `${shown(plain(text).slice(0, at)).html}\n` : ""}${open.html}`, written: true };
  }

  function voice(place) {
    if (!here(place) || speaker() !== "screen") return null;
    const turn = ++turns;
    let until = 0, over = false, whole = false, resolve;
    const played = new Promise((r) => { resolve = r; });
    const done = (heard) => { if (over) return; over = heard ? "heard" : "gone"; clearTimeout(playing.get(turn)?.timer); playing.delete(turn); resolve(heard); };
    const stop = () => { if (over) return; tell({ type: "hush", turn }); done(true); };
    playing.set(turn, { done, stop, place, timer: null });
    const longer = (ms) => { until = Math.max(until, now() + LEAD_MS) + ms; };
    return {
      LEAD_MS,
      // pcm: 16 bit, mono; words: what is said with it, "" where it goes on with what was.
      play(pcm, words = "", rate = 48_000) {
        if (over) return;
        longer((pcm.length / 2 / rate) * 1000);
        tell({ type: "voice", turn, rate, words, pcm: pcm.toString("base64") });
      },
      // The same as a file, an MP3 or a WAV, in base64, ms long.
      file(base64, words, ms) {
        if (over) return;
        longer(ms);
        tell({ type: "voice", turn, words, file: base64 });
      },
      whole() {
        if (over || whole) return;
        whole = true;
        playing.get(turn).timer = setTimeout(() => done(on()), Math.max(0, until - now()) + LATE_MS); // not told, but the page is there: it was heard
        tell({ type: "voiceEnd", turn });
      },
      // All of it was heard, as the page tells it, or as long as it must take. → false when the screen went away meanwhile.
      async end() { this.whole(); return played; },
      // The screen went away: what is still to come is said by the device itself.
      gone: () => over === "gone",
      stop,
    };
  }

  return {
    here, voice,
    // Whether the assistant is heard out of a television now: it is not turned down then while the owner talks.
    aloud: () => on() && speaker() === "screen" && television(),
    // listening, thinking, speaking, idle: what the ear at this place is at.
    at(place, state) { if (here(place)) tell({ type: "at", state }); },
    heard(place, text) { if (!here(place) || !text) return; stands = moved = false; tell({ type: "heard", text: String(text).slice(0, 2000) }); },
    // "Further down" while an answer stands there: done, and nothing else comes of it. → whether it was that.
    readsOn(place, text) {
      const way = here(place) && (stands || lies) ? [text, afterCall(text)].filter(Boolean).map((t) => wayOf(t, language(), assistantName()) ?? wayOf(t, "en", assistantName())).find(Boolean) ?? null : null; // written in English now and then
      if (way) tell({ type: "scroll", to: way });
      return !!way;
    },
    // A sentence of the answer that the device itself says; out of the screen its words come with their sound.
    says(place, words) { if (words && !moved && here(place) && speaker() !== "screen") tell({ type: "says", words }); },
    // All of the answer, once it is written.
    answer(place, text) { if (!here(place) || !text?.trim()) return; stands = any = true; if (!moved) tell({ type: "answer", ...withAsk(text) }); },
    // The question a session waits for the owner with stands there as such, not as a sentence of what it said.
    asks(q) { open = q; },
    // The page tells which permission stands there, and whether all of it was in sight; null: another thing does.
    stands(id, whole) {
      const last = cards.at(-1), at = now();
      if (last && last.till === null) { if (last.id === id) { if (whole && !last.whole) last.whole = at; return; } last.till = at; }
      if (id) { cards.push({ id, from: at, till: null, whole: whole ? at : null }); cards.splice(0, Math.max(0, cards.length - 8)); }
    },
    // The one the owner had before them when they began to speak at that moment: the last that stood there long enough by then.
    seenBy(start) {
      const card = cards.findLast((x) => x.from <= start - SEEN_MS);
      if (!card || (card.till !== null && start - card.till > REMEMBERED_MS)) return null;
      return { id: card.id, whole: cards.some((x) => x.id === card.id && x.whole !== null && x.whole <= start) };
    },
    // Whether the session the owner is put through to has something there to be read.
    lies(is) { lies = is; any ||= is; },
    toRead: () => stands || lies,
    // The owner wants to read further, in words only a model understands: "up", "down", "top" or "end"; the answer before comes back for it.
    // → whether there was one.
    scroll(to) { if (!on() || !any) return false; moved = stands = true; tell({ type: "scroll", to }); return true; },
    played(turn) { playing.get(turn)?.done(true); },
    // The owner speaks there again: what is still being said of the last answer is over.
    hush(place) { for (const t of [...playing.values()]) if (t.place === place) t.stop(); },
    // Closed: nobody waits for the rest of an answer.
    end() { cards.length = 0; stands = moved = any = lies = false; for (const { done } of [...playing.values()]) done(false); },
  };
}
