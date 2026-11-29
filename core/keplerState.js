// core/keplerState.js — what the assistant is doing right now, for HUD-style
// visualizations (VS Code webview, dashboard). Server-side approximation:
// speech is marked when TTS audio is produced, with a duration estimated
// from the text (playback happens in the browser, so the clock is close,
// not exact). Thinking = askKepler in flight.

import { getConfig } from "./config.js";

let speaking = null; // { text, since, until, chunk: { text, startedAt, ms } }
// chunk = the sentence audible right now — subtitles reveal it word by word
// over [startedAt, startedAt + ms]; text = the whole window, for context.
let thinking = 0;
let lastSpoken = null; // { text, at }

const CHARS_PER_SEC = 14;

export function markSpeaking(text) {
  const t = String(text ?? "").trim();
  if (!t) return;
  const ms = Math.min(90_000, Math.max(1_500, (t.length / CHARS_PER_SEC) * 1000 + 600));
  const now = Date.now();
  // Voice replies stream sentence by sentence and arrive faster than they
  // play — chain them into one speaking window instead of restarting it.
  if (speaking && speaking.until > now) {
    const joined = (speaking.text + " " + t).trim();
    // Queued behind what is still playing: this chunk starts when that ends.
    const chunk = { text: t, startedAt: speaking.until, ms };
    speaking = { text: joined.slice(-600), since: speaking.since, until: speaking.until + ms, chunk };
  } else {
    speaking = { text: t.slice(0, 600), since: now, until: now + ms, chunk: { text: t, startedAt: now, ms } };
  }
  lastSpoken = { text: speaking.text.slice(-400), at: now };
}

// Real playback reported by the voice companion: this chunk plays NOW for
// ms milliseconds (0 = unknown → estimate). Replaces the window rather than
// appending — the companion reports every chunk, and DONE ends it.
export function markPlayback(text, ms) {
  const t = String(text ?? "").trim();
  if (!t) return;
  const now = Date.now();
  const audible = ms > 0 ? ms : Math.max(1_500, (t.length / CHARS_PER_SEC) * 1000 + 600);
  const joined = speaking ? (speaking.text + " " + t).trim() : t;
  speaking = {
    text: joined.slice(-600), since: speaking?.since ?? now, until: now + audible + 400,
    chunk: { text: t, startedAt: now, ms: audible },
  };
  lastSpoken = { text: speaking.text.slice(-400), at: now };
}

// Where the assistant is "looking": the entity it just looked up or is talking
// about. Avatars turn their head toward that node in the knowledge net.
let focus = null; // { key, at }
export function markFocus(key) {
  if (key) focus = { key: String(key), at: Date.now() };
}

export function beginThinking() { thinking++; }
export function endThinking() { thinking = Math.max(0, thinking - 1); }

/** "Do not disturb": drop the speaking window immediately so every HUD goes
 *  quiet on the next poll — the audio itself is killed by the companion. */
export function stopSpeaking() { speaking = null; }

export function getKeplerState() {
  const now = Date.now();
  if (speaking && speaking.until <= now) speaking = null;
  let dnd = false;
  try { dnd = !!getConfig().silentMode; } catch { /* config unavailable */ }
  const mode = dnd ? "dnd" : speaking ? "speaking" : thinking > 0 ? "thinking" : "idle";
  if (focus && now - focus.at > 45_000) focus = null;
  return {
    mode,
    dnd,
    focus: focus?.key ?? null,
    text: speaking?.text ?? null,
    speakingSince: speaking?.since ?? null,
    speakingUntil: speaking?.until ?? null,
    chunk: speaking?.chunk ?? null,
    lastSpoken,
    now,
  };
}
