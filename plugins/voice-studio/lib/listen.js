// What in a recording makes a good example for a voice: a live voice goes on from a few seconds of speech, so they decide
// nearly everything. scan() finds who talks and where; choose() takes the best stretches of one of them, whole sentences of
// four to eight seconds, clean, with the words said in them — and once more without the music, where there is some.
import { VAD_FRAME } from "../../../assistant/sttLocal.js";
import { speechOf, join } from "../../../assistant/ownerVoice.js";
import { HIGH, LOW, concat, db, exampleOf, levelled, levels, lower, pitches, plain, share } from "./sound.js";

const FRAME_S = VAD_FRAME / LOW;
const LEAST_S = 3.6, GOOD_S = 6, MOST_S = 8.5; // how long an example is
const PHRASE_GAP_S = 0.35;    // a pause this long ends a phrase
const BREATH_S = 0.9;         // phrases with longer pauses between them are no one stretch …
const APART_S = 4;            // … unless there is little else: short ones up to this far apart are put together …
const JOINT_S = 0.4;          // … with a pause this long
const CANDIDATES = 36, WANTED = 6;
const SAME = 0.42;            // two stretches as alike as this are one person's
const NOISY_DB = 26;          // speech less far over its background than this is looked at for music …
const MUSIC_DB = 16;          // … which is what lies at most this far under the voice most of the time: one bang is none
const HOPELESS_DB = 8;

const breathe = () => new Promise((r) => setImmediate(r)); // the server goes on meanwhile
const alike = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const round = (v) => +v.toFixed(2);

const GERMAN = /\b(der|die|das|und|ich|nicht|ist|ein|eine|wir|sie|mit|auf|zu|den|es|war|hat|aber|auch|noch|wie|dann|was)\b/gi;
const ENGLISH = /\b(the|and|to|of|is|it|you|that|we|was|for|but|with|have|this|what|not|are|so|they)\b/gi;
export const languageOf = (text) => ((text.match(ENGLISH) ?? []).length > (text.match(GERMAN) ?? []).length ? "en" : "de");

// Speech frames as phrases [first, last]; one that goes on and on is cut where it is quietest (cut: true).
export function phrasesOf(speech, loud) {
  const phrases = [];
  let from = -1, last = -1;
  speech.forEach((s, i) => {
    if (!s) return;
    if (from >= 0 && (i - last) * FRAME_S > PHRASE_GAP_S) { phrases.push([from, last]); from = i; }
    if (from < 0) from = i;
    last = i;
  });
  if (from >= 0) phrases.push([from, last]);
  return phrases.flatMap(([a, b]) => {
    const out = [];
    let start = a;
    while ((b - start) * FRAME_S > MOST_S) {
      let at = start + Math.round(LEAST_S / FRAME_S);
      for (let i = at; i < start + Math.round(MOST_S / FRAME_S); i++) if (loud[i] < loud[at]) at = i;
      out.push({ from: start, to: at, cut: true });
      start = at;
    }
    out.push({ from: start, to: b, cut: out.length > 0 });
    return out;
  });
}

// Every stretch of phrases as long as an example, with how good it is: { from, to, seconds, clean, score, of? }.
export function stretchesOf(phrases, speech, loud, clipped = () => 0) {
  const seconds = (p) => (p.to - p.from) * FRAME_S, found = [];
  const cleanOf = (a, b) => {
    const said = [], quiet = [];
    for (let k = Math.max(0, a - 12); k < Math.min(loud.length, b + 14); k++) (speech[k] ? said : quiet).push(loud[k]);
    return { clean: share(said, 0.5) - share(quiet, 0.3), even: share(said, 0.9) - share(said, 0.3) };
  };
  for (let i = 0; i < phrases.length; i++) for (let j = i; j < phrases.length; j++) {
    const from = phrases[i].from, to = phrases[j].to, s = (to - from) * FRAME_S;
    if (s > MOST_S || (j > i && (phrases[j].from - phrases[j - 1].to) * FRAME_S > BREATH_S)) break;
    if (s < LEAST_S) continue;
    const { clean, even } = cleanOf(from, to);
    found.push({ from, to, seconds: s, clean, score: Math.min(clean, 40) / 10 - Math.abs(s - GOOD_S) * 0.25 - Math.max(0, even - 14) * 0.08 - clipped(from, to) * 0.02 - (phrases[i].cut || phrases[j].cut ? 1.2 : 0) });
  }
  if (found.length >= 4) return found;
  for (let i = 0; i < phrases.length; i++) {
    const of = [phrases[i]];
    let s = seconds(of[0]);
    if (s >= LEAST_S) continue;
    for (let j = i + 1; j < phrases.length && s < LEAST_S + 0.6; j++) {
      if (s + seconds(phrases[j]) > MOST_S || (phrases[j].from - phrases[j - 1].to) * FRAME_S > APART_S) break;
      of.push(phrases[j]);
      s += seconds(phrases[j]) + JOINT_S;
    }
    if (s < LEAST_S || of.length < 2) continue;
    const from = of[0].from, to = of.at(-1).to, { clean } = cleanOf(from, to);
    found.push({ from, to, seconds: s, clean, score: Math.min(clean, 40) / 10 - Math.abs(s - GOOD_S) * 0.25 - 0.4 * of.length, of: of.map((p) => ({ from: p.from, to: p.to })) });
  }
  return found;
}

// A stretch's sound with a little room around it; by: how many samples of `x` one of 16 kHz is.
function soundOf(stretch, x, by) {
  const end = Math.floor(x.length / by), pieces = stretch.of ?? [stretch];
  return concat(pieces.flatMap(({ from, to }, i) => {
    const cut = x.slice(Math.max(0, from - 3) * VAD_FRAME * by, Math.min(end, (to + 6) * VAD_FRAME) * by);
    return i ? [new Float32Array(Math.round((JOINT_S - 9 * FRAME_S) * LOW) * by), cut] : [cut];
  }));
}

// Stretches with a voice print each ({ voice, seconds, clean }) → who they are of: { list, seconds }, the one who talks most first.
export function peopleOf(stretches) {
  const middle = (list) => {
    const m = list[0].voice.map((_, i) => list.reduce((sum, c) => sum + c.voice[i] * c.seconds, 0)), n = Math.hypot(...m);
    return m.map((v) => v / n);
  };
  const people = [];
  const add = (p, list) => { p.list.push(...list); p.voice = middle(p.list); };
  for (const c of [...stretches].sort((a, b) => b.clean - a.clean)) {
    const near = people.map((p) => alike(p.voice, c.voice)), i = near.indexOf(Math.max(...near));
    if (i >= 0 && near[i] > SAME) add(people[i], [c]); else people.push({ list: [c], voice: c.voice });
  }
  for (let i = 0; i < people.length; i++) for (let j = people.length - 1; j > i; j--) {
    if (alike(people[i].voice, people[j].voice) > SAME + 0.08) add(people[i], people.splice(j, 1)[0].list);
  }
  for (const p of people) p.seconds = p.list.reduce((sum, c) => sum + c.seconds, 0);
  people.sort((a, b) => b.seconds - a.seconds);
  const often = people.filter((p) => p.list.length > 1 || p.seconds > 7); // else a mumble, or an extra's one word
  return (often.length ? often : people.slice(0, 1)).slice(0, 5);
}

/**
 * vad(): a fresh voice detector; words(samples of 16 kHz) → what is said, word for word; embed(samples) → a voice print of
 * length 1; voiceOnly(samples, rate) → them without the music.
 */
export function createEar({ vad, words, embed, voiceOnly }) {
  /** Who talks in it: high at 48 kHz, tell(note) what it is at → { said, stretches, people: [{ id, seconds, sound }] }. Throws in plain words when nothing in it will do. */
  async function scan(high, tell = () => {}) {
    const x = lower(high), isSpeech = speechOf(vad()), speech = [], loud = [];
    tell("Listening for speech");
    for (let i = 0; i + VAD_FRAME <= x.length; i += VAD_FRAME) {
      const frame = x.slice(i, i + VAD_FRAME);
      speech.push(isSpeech(frame));
      loud.push(db(frame));
      if (speech.length % 500 === 0) await breathe();
    }
    const said = Math.round(speech.filter(Boolean).length * FRAME_S);
    if (said < 5) throw plain(said < 1 ? "I hear nobody talking in this recording." : `There are only ${said} seconds of talking in it. I need at least 10, better a minute.`);
    const clipped = (from, to) => { let n = 0; for (let k = from * VAD_FRAME * 3; k < to * VAD_FRAME * 3; k += 3) if (Math.abs(high[k]) > 0.985) n++; return n; };
    const found = stretchesOf(phrasesOf(speech, loud), speech, loud, clipped).sort((a, b) => b.score - a.score), few = [];
    for (const c of found) if (few.length < CANDIDATES && few.every((o) => c.to < o.from || c.from > o.to)) few.push(c);
    if (!few.length) throw plain("The talking in it is too choppy: I need a few sentences in one go.");
    tell("Checking who is speaking");
    for (const c of few) {
      const frames = [];
      for (let k = c.from; k <= c.to && frames.length < 4 / FRAME_S; k++) if (speech[k]) frames.push(x.slice(k * VAD_FRAME, (k + 1) * VAD_FRAME));
      c.voice = await embed(join(frames));
    }
    const people = peopleOf(few);
    people.forEach((p, i) => { p.id = `p${i + 1}`; for (const c of p.list) c.who = p.id; });
    return {
      said, stretches: few.filter((c) => c.who).map(({ voice, ...c }) => c),
      people: people.map((p) => ({ id: p.id, seconds: Math.round(p.seconds), sound: soundOf(p.list.reduce((a, b) => (b.score > a.score ? b : a)), high, 3) })).map((p) => ({ ...p, sound: levelled(p.sound) })),
    };
  }

  /** The examples of one of them → { language, notes, whose, clips: [{ id, from, to, words, is, apart?, sound }] }. */
  async function choose(high, { stretches }, who, tell = () => {}) {
    const x = lower(high), his = stretches.filter((c) => c.who === who), notes = [], good = [];
    for (const c of [...his].sort((a, b) => b.score - a.score)) {
      if (good.length >= 10) break;
      if (c.clean < HOPELESS_DB && good.length >= 4) continue; // there are better ones
      const sound = soundOf(c, high, 3);
      let part = soundOf(c, x, 1), alone = null;
      if (c.clean < NOISY_DB && good.length < 8) {
        tell("Taking the music out");
        const voice = await voiceOnly(sound, HIGH);
        if (share(levels(sound.map((v, i) => v - voice[i])), 0.5) > share(levels(voice), 0.8) - MUSIC_DB) { alone = voice; part = lower(voice); }
      }
      tell("Writing down the words");
      const said = (await words(part)).trim(), rate = said.length / c.seconds;
      if (said.split(/\s+/).length < 6 || rate < 6 || rate > 26) continue; // music, a mumble, another language
      const ends = /[.!?…]$/.test(said), tone = pitches(part);
      good.push({
        ...c, sound, alone, rate, moves: tone.length > 8 ? 12 * Math.log2(share(tone, 0.9) / share(tone, 0.1)) : 0,
        words: ends ? said : `${said.replace(/[,;:–-]+$/, "")}.`, score: c.score + (/^\p{Lu}/u.test(said) ? 0.8 : 0) + (ends ? 0.3 : -0.6), // whole sentences first
      });
    }
    if (!good.length) throw plain("I hear a voice, but I cannot make out the words. Is there music under it?");
    good.sort((a, b) => b.score - a.score);
    const music = good.filter((c) => c.alone).length, clips = good.slice(0, music > 2 ? 4 : WANTED);
    if (music) notes.push("There is music or noise under the voice. Where it is, you hear it twice: as it is, and taken out.");
    else if (share(clips.map((c) => c.clean), 0.5) < 18) notes.push("There is quite some noise under the voice. It works, but a quieter recording would sound better.");
    const seconds = his.reduce((sum, c) => sum + c.seconds, 0);
    if (seconds < 15) notes.push(`Only ${Math.round(seconds)} seconds of good talking: a minute gives me more to choose from.`);
    if (clips.length > 2) for (const [key, sign, word] of [["moves", 1, "lively"], ["moves", -1, "calm"], ["rate", 1, "quick"], ["rate", -1, "slow"]]) {
      clips.reduce((a, b) => (sign * (b[key] - a[key]) > 0 ? b : a)).is ??= word; // what sets it apart
    }
    const whose = [];
    for (let i = 0, sum = 0; i < good.length && sum < 20; sum += good[i++].seconds) whose.push(levelled(good[i].alone ?? good[i].sound));
    return {
      language: languageOf(good.map((c) => c.words).join(" ")), notes, whose: concat(whose),
      clips: clips.flatMap((c, i) => {
        const at = (frame) => round(Math.max(0, frame) * FRAME_S), one = { id: `c${i + 1}`, from: at(c.from - 3), to: at(c.to + 6), words: c.words, is: c.is ?? null, sound: exampleOf(c.sound) };
        return c.alone ? [one, { ...one, id: `c${i + 1}v`, apart: true, sound: exampleOf(c.alone) }] : [one];
      }),
    };
  }
  return { scan, choose };
}
