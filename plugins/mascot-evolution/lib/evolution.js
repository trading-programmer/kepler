// One evolution step and the looks kept: the knowledge net's digest → the model picks ONE change (JSON) → OpenAI's image
// model edits the current look with it → the eyes checked to be where the figure draws them → the look and its sprite
// kept under the plugin's data folder, the owner told. Every look is kept; the owner may go back to any, or to the base.
//
//   <root>/looks/<n>.png          the full look (1024 px), the reference for the next one
//   <root>/looks/<n>-sprite.png   its sprite for media/avatar.js (eyes painted out, background cut out: core/mascot.js)
//   <root>/history.json           [{ n, at, from, change, reason, quality, usage }]
//   <root>/state.json             { current: n | 0 (the base), lastAttemptAt, lastError }

import fs from "node:fs";
import path from "node:path";
import { digestText } from "./digest.js";
import { renameOver } from "../../../core/renameOver.js";

export const IMAGE_MODEL = "gpt-image-2";
export const EDITS_URL = "https://api.openai.com/v1/images/edits";
export const CADENCE_DAYS = { weekly: 7, fortnightly: 14, monthly: 30, manual: null };
export const QUALITIES = ["low", "medium", "high"];
const DAY = 86_400_000;
const RETRY_AFTER_FAILURE = DAY; // a failed render costs too: the schedule tries again a day later at the earliest

// Said to the image model before the change: everything but the change stays as it is.
export const PREAMBLE = "Edit this picture of a mascot. Keep exactly the same character in exactly the same rendering style: the same glowing "
  + "ice-blue planet body with the same shape, colours and lighting; the same dark visor with the same two glowing oval eyes, at exactly "
  + "the same place and size, nothing in front of them; the same stubby arms and pose; the same position, size and framing in the "
  + "picture; the same dark navy background. No text, letters or logos. Change only this: ";

export function systemPrompt({ assistant, language }) {
  return `You decide how ${assistant}'s mascot changes next. The mascot is a small glowing ice-blue planet with a dark visor, two glowing `
    + `oval eyes, stubby arms and a tilted orbit ring with a moon, on a dark navy background. Its look grows slowly with what its owner `
    + `works on and cares about, as their knowledge net shows it: one change at a time.

Rules:
- ONE change: one addition or one tweak — a surface marking or texture, a ring, a moon (each moon stands for a milestone), an `
    + `accessory, the glow's tint. Build on the changes so far; never undo or repeat one.
- The base body, its colours, the visor, the eyes, the pose and the framing never change. Nothing may cover or touch the visor or the eyes.
- Tasteful and small enough to read at 64 px. Nothing that reads as a joke at the owner's expense, nothing political, nothing about a person.
- The image prompt describes only what to draw: no names of people, companies or private details — it goes to an outside image service.

Answer with one JSON object and nothing else:
{"change": "<a few words in English: what changes>", "reason": "<one short sentence in ${language} the owner reads: the change and `
    + `why, e.g. 'A skipper's cap: sailing season.'>", "imagePrompt": "<in English: exactly what to add or alter, where, its size, colour and material>"}`;
}

export function question({ digest, history, current }) {
  const done = history.length
    ? history.map((h) => `- #${h.n}${h.from ? ` (from #${h.from})` : ""}: ${h.change} — ${h.reason}`).join("\n")
    : "- (none: it is still the base mascot)";
  return `${digestText(digest)}

Changes so far:
${done}

The look it shows now: ${current ? `#${current}` : "the base mascot"}; the next change is made on that one.

What is its next change?`;
}

// The model's answer → { change, reason, imagePrompt }; anything else is refused with what was wrong.
export function parseChange(text) {
  const m = /\{[\s\S]*\}/.exec(String(text ?? ""));
  if (!m) throw new Error(`the model answered without a JSON object: ${String(text ?? "").slice(0, 200)}`);
  let o;
  try { o = JSON.parse(m[0]); } catch (e) { throw new Error(`the model's JSON does not parse: ${e.message}`); }
  const limits = { change: 120, reason: 240, imagePrompt: 1200 };
  for (const [k, max] of Object.entries(limits)) {
    if (typeof o[k] !== "string" || !o[k].trim()) throw new Error(`the model's answer has no "${k}"`);
    if (o[k].length > max) throw new Error(`the model's "${k}" is longer than ${max} characters`);
  }
  return { change: o.change.trim(), reason: o.reason.trim(), imagePrompt: o.imagePrompt.trim() };
}

// One edit by OpenAI's image model: the current look (PNG) and the prompt → { png, usage }.
export async function renderLook({ fetch, apiKey, image, prompt, quality }) {
  if (!QUALITIES.includes(quality)) throw new Error(`quality must be one of ${QUALITIES.join(", ")}, not ${quality}`);
  const form = new FormData();
  form.append("model", IMAGE_MODEL);
  form.append("image", new Blob([image], { type: "image/png" }), "look.png");
  form.append("prompt", prompt);
  form.append("quality", quality);
  form.append("size", "1024x1024");
  form.append("output_format", "png");
  form.append("n", "1");
  const res = await fetch(EDITS_URL, { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal: AbortSignal.timeout(300_000) });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`OpenAI's image model refused the edit (${res.status}): ${body?.error?.message ?? res.statusText}`);
  const b64 = body?.data?.[0]?.b64_json;
  if (!b64) throw new Error("OpenAI's image model answered without a picture");
  return { png: Buffer.from(b64, "base64"), usage: body.usage ?? null };
}

// deps: root (the data folder), apiKey() (OPENAI_API_KEY or null), settings() ({ cadence, quality }), digest() (the
// knowledge digest), ask({ systemInstruction, question, interactive }) → the model's text, fetch, tell(entry, file) (the
// owner told), mascot (core/mascot.js: checkEyes, spriteOf, coreSource), identity ({ assistantName, languageName }), now.
export function createEvolution({ root, apiKey, settings, digest, ask, fetch, tell, mascot, identity, now = Date.now }) {
  const looks = path.join(root, "looks");
  const files = { history: path.join(root, "history.json"), state: path.join(root, "state.json") };
  const fullOf = (n) => path.join(looks, `${n}.png`);
  const spriteFileOf = (n) => path.join(looks, `${n}-sprite.png`);
  const read = (f, empty) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : empty);
  // Written whole and renamed: a crash halfway never leaves half a file.
  const write = (f, value) => {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(`${f}.tmp`, JSON.stringify(value, null, 2));
    renameOver(`${f}.tmp`, f);
  };
  let history = read(files.history, []);
  let state = { current: 0, lastAttemptAt: null, lastError: null, ...read(files.state, {}) };
  const saveState = (patch) => { state = { ...state, ...patch }; write(files.state, state); };
  let running = null;

  // Why the schedule makes no change now, or null when it is due.
  function notDue() {
    if (!apiKey()) return "no OpenAI key (OPENAI_API_KEY)";
    const days = CADENCE_DAYS[settings().cadence];
    if (days === undefined) throw new Error(`cadence must be one of ${Object.keys(CADENCE_DAYS).join(", ")}, not ${settings().cadence}`);
    if (days === null) return "changes only when the owner asks";
    const last = history.at(-1);
    if (last && now() - Date.parse(last.at) < days * DAY) return `the last change was less than ${days} days ago`;
    if (state.lastError && state.lastAttemptAt && now() - Date.parse(state.lastAttemptAt) < RETRY_AFTER_FAILURE) return "the last try failed less than a day ago";
    return null;
  }

  async function step({ interactive }) {
    const key = apiKey();
    if (!key) throw new Error("the mascot's evolution needs an OpenAI API key: add OPENAI_API_KEY in Settings › Connections");
    saveState({ lastAttemptAt: new Date(now()).toISOString() });
    let entry;
    try {
      const from = state.current;
      const change = parseChange(await ask({
        systemInstruction: systemPrompt({ assistant: identity.assistantName(), language: identity.languageName() }),
        question: question({ digest: await digest(), history, current: from }),
        interactive,
      }));
      const { png, usage } = await renderLook({
        fetch, apiKey: key, image: from ? fs.readFileSync(fullOf(from)) : mascot.coreSource(), prompt: PREAMBLE + change.imagePrompt, quality: settings().quality,
      });
      try { mascot.checkEyes(png); } catch (e) { throw new Error(`the new look was not kept: ${e.message}`); }
      const sprite = mascot.spriteOf(png);
      const n = Math.max(0, ...history.map((h) => h.n)) + 1;
      fs.mkdirSync(looks, { recursive: true });
      fs.writeFileSync(fullOf(n), png);
      fs.writeFileSync(spriteFileOf(n), sprite);
      entry = { n, at: new Date(now()).toISOString(), from, ...change, quality: settings().quality, usage };
      history = [...history, entry];
      write(files.history, history);
      saveState({ current: n, lastError: null });
    } catch (e) {
      saveState({ lastError: e.message });
      throw e;
    }
    // The look is kept and shown whether or not the message reaches the owner.
    await tell(entry, fullOf(entry.n));
    return entry;
  }

  return {
    history: () => history,
    state: () => state,
    notDue,
    // The sprite the figure draws (ctx.mascot), or null for the core one.
    look: () => (state.current ? { id: String(state.current), file: spriteFileOf(state.current) } : null),
    // One step now; one at a time. interactive: the owner asked (not held by the background budget).
    evolve({ interactive = false } = {}) {
      if (running) throw new Error("the mascot is changing already: wait for that look");
      running = step({ interactive }).finally(() => { running = null; });
      return running;
    },
    // The schedule's tick: a step when one is due → the new look, or null with nothing done.
    async tick() {
      if (running || notDue()) return null;
      return this.evolve();
    },
    // Back to a kept look, or to the base (0).
    use(n) {
      if (!Number.isInteger(n) || n < 0) throw new Error(`a look's number is a whole number ≥ 0 (0: the base mascot), not ${n}`);
      if (n && !history.some((h) => h.n === n)) throw new Error(`there is no look #${n}: the looks are ${history.map((h) => `#${h.n}`).join(", ") || "none yet"}`);
      if (n && !fs.existsSync(spriteFileOf(n))) throw new Error(`look #${n}'s sprite is missing: ${spriteFileOf(n)}`);
      saveState({ current: n });
      return n ? history.find((h) => h.n === n) : null;
    },
  };
}
