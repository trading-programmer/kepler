// Another Kepler's voice for this one (config voice.tts.kepler: "<its id>" as it speaks itself, or "<its id>:<voice>"): a
// laptop with the graphics card for a live voice speaks for the one without. No Claude is involved on either side. While
// the other one is not there, or fails before the first sound, this one speaks itself — then for the whole answer: the
// voice changes between answers, not in one.
import { getConfig } from "../../core/config.js";
import { keplers } from "./current.js";

const FIRST_MS = 4_000, NEXT_MS = 20_000, REST_MS = 30_000, KEPT = 200;
const own = new Set(); // the answers this one speaks itself
let restUntil = 0, said = null;

const chosen = () => { const v = getConfig().voice?.tts?.kepler; if (!v || v === "own") return null; const [id, ...voice] = v.split(":"); return { id, voice: voice.join(":") || null }; };

// What Settings offers: each paired Kepler that speaks, and the voices it has.
export function borrowable() {
  return [{ value: "own", label: "This Kepler" }, ...(keplers()?.all() ?? []).filter((k) => k.about?.speaks).flatMap((k) => [
    { value: k.id, label: `${k.name}, as it speaks itself` }, ...(k.about.voices ?? []).map((v) => ({ value: `${k.id}:${v.id}`, label: `${k.name}: ${v.label}` })),
  ])];
}

function stay(turn, why) {
  if (turn) { own.add(turn); if (own.size > KEPT) own.delete(own.values().next().value); }
  if (why !== said) { said = why; console.log(`[tts] this Kepler speaks itself (${why})`); }
}

const there = () => {
  const c = chosen(), k = c && keplers()?.all().find((x) => x.id === c.id);
  return !c ? null : { ...c, k, why: !k ? "the other Kepler is not paired or switched off" : !k.connected ? `${k.name} is not connected` : Date.now() < restUntil ? `${k.name} just failed` : null };
};

// Whether what it speaks is heard while it still speaks; null: this one speaks.
export const borrowedInPieces = () => { const t = there(); return !t || t.why ? null : !!t.k.about?.pieces; };

// Its sound, piece by piece, or null when this one speaks: { parts(text), failed(e) }.
export function borrowedVoice(turn) {
  const t = there();
  if (!t || (turn && own.has(turn))) return null;
  if (t.why) { stay(turn, t.why); return null; }
  said = null;
  return {
    async* parts(text) { for await (const p of keplers().stream(t.id, "voice", { text, voice: t.voice, turn }, { firstMs: FIRST_MS, nextMs: NEXT_MS })) yield Buffer.from(p, "base64"); },
    failed(e) { restUntil = Date.now() + REST_MS; stay(turn, `${t.k.name}: ${e.message}`); },
  };
}
export const _forgetForTests = () => { own.clear(); restUntil = 0; said = null; };
