// Proactive dispatcher — turns a brainProactive `evaluate()` decision into
// a routed message. Owns the side effects:
//   - Pick the route (silent / chat / voice / phone) based on cfg.silentMode,
//     at-PC state, severity thresholds, and mute window.
//   - Synthesize TTS to data/proactive_audio/{id}.mp3 for voice.
//   - Away from the PC: a "phone" row, which the phone app picks up
//     (it polls /api/chat/proactive-since and shows a notification).
//   - Persist a proactive_messages row in every case.
//
// The voice MP3 is claimed by the long-poll endpoint /api/voice/proactive/next
// when the local voiceCompanion process polls for it.

import fs from "fs";
import path from "path";
import { synthesize, ttsEnabled } from "./tts.js";
import { timezone } from "../core/identity.js";
import { brainConfig } from "../core/settingsSchema.js";
import { isAtPc } from "../core/atPc.js";
import {
  insertProactiveMessage,
  setProactiveAudioPath,
  setProactiveRoute,
  markProactiveDispatched,
} from "../core/db.js";
import { emitVoiceReady, emitPhoneReady } from "./proactiveBus.js";

const SEVERITY_RANK = { low: 1, med: 2, high: 3 };
const AUDIO_DIR = path.resolve("data/proactive_audio");

function ensureAudioDir() {
  if (!fs.existsSync(AUDIO_DIR)) fs.mkdirSync(AUDIO_DIR, { recursive: true });
}

export function inMuteWindow(cfg) {
  const w = cfg?.brainProactive?.muteWindow;
  if (!w) return false;
  const h = Number(new Intl.DateTimeFormat("en-US", { timeZone: timezone(), hour: "numeric", hourCycle: "h23" }).format(new Date()));
  const start = w.startHour ?? 22;
  const end = w.endHour ?? 7;
  // Window crosses midnight if end <= start, e.g. 22..7.
  return start > end ? (h >= start || h < end) : (h >= start && h < end);
}

function meetsSeverity(severity, threshold) {
  return (SEVERITY_RANK[severity] ?? 0) >= (SEVERITY_RANK[threshold] ?? 99);
}

/**
 * Decide the route for a proactive message.
 *   - 'silent'  — the owner switched Silent on: post to chat only, no audio, no push
 *   - 'phone'   — the owner is away AND severity >= minSeverityForPhone: mobile push
 *   - 'voice'   — the owner is at the PC AND severity >= minSeverityForVoice: TTS (when speech output is on)
 *   - 'chat'    — otherwise: visible in the chat, no audio
 */
async function pickRoute({ severity, cfg }) {
  if (cfg?.silentMode) return "silent";
  if (inMuteWindow(cfg)) return "chat"; // mute = no voice or phone, but chat history still records it
  const atPc = await isAtPc();
  const proCfg = brainConfig("brainProactive", cfg);
  const minVoice = proCfg.minSeverityForVoice;
  const minPhone = proCfg.minSeverityForPhone;

  if (atPc && meetsSeverity(severity, minVoice) && ttsEnabled(cfg)) {
    // Real presence (calendar, chat status) beats every heuristic: no voice into a call, meeting, presentation or
    // do-not-disturb — those land in chat instead.
    const { isInterruptible } = await import("./presence.js");
    if (await isInterruptible({ severity })) return "voice";
    return "chat";
  }
  if (!atPc && meetsSeverity(severity, minPhone)) return "phone";
  return "chat";
}

async function deliverVoice({ id, message }) {
  ensureAudioDir();
  const buf = await synthesize({
    text: message,
    markState: false, // played later by the companion, which reports playback
  });
  const filePath = path.join(AUDIO_DIR, `${id}.mp3`);
  fs.writeFileSync(filePath, buf);
  return filePath;
}

/**
 * Straight to the owner's phone, whatever the at-PC heuristic says: a question a
 * driven session waits on, a VPN that dropped — those belong on the phone
 * (keyboard idle says little). Silent mode and the
 * mute window still hold; the message is in the chat history either way.
 * card: a session's question, which the app answers from the notification.
 */
export async function pushToPhone({ message, severity = "high", sources = [], triggerSource, cfg, card = null }) {
  const quiet = cfg?.silentMode || inMuteWindow(cfg);
  const id = insertProactiveMessage({
    severity, triggerSource, message, route: quiet ? "chat" : "phone", sources, dispatchedAt: new Date().toISOString(),
  });
  if (!quiet) emitPhoneReady();
  return { id, pushOk: !quiet, pushReason: quiet ? "silent mode or mute window" : null };
}

/**
 * A link the owner asked for, onto their phone: the row is nothing but the link, and the app opens such a notification's
 * link on a tap. Asked for, so neither silent mode nor the mute window holds it back (the phone's own do-not-disturb does).
 */
export function sendLink({ url, title }) {
  let address;
  try { address = new URL(String(url ?? "").trim()); } catch { throw new Error(`'url' is not a full address: ${url}`); }
  if (!/^https?:$/.test(address.protocol)) throw new Error(`'url' must start with https:// or http://, not ${address.protocol}`);
  // What would end a Markdown link early: brackets in the title, parentheses in the address.
  const shown = String(title ?? "").replace(/[\[\]\s]+/g, " ").trim();
  if (!shown) throw new Error("'title' must say what the link is");
  const href = address.href.replace(/\(/g, "%28").replace(/\)/g, "%29");
  const id = insertProactiveMessage({
    severity: "med", triggerSource: "link", message: `[${shown}](${href})`, route: "phone", sources: [], dispatchedAt: new Date().toISOString(),
  });
  emitPhoneReady();
  return { id, url: href };
}

/**
 * A done-notice for work the owner set going (assistant/operator.js): on the phone
 * always, as pushToPhone puts it, and spoken at the PC as well where the voice route
 * would speak it. One row for both — its audio claimed by the companion like a voice
 * row's — so neither the chat nor the phone shows it twice.
 * origin: where the owner ordered the work. From the phone: the phone alone, silent at the PC whatever the voice route
 * says; the row carries it, and the app reads it aloud while it is open (Feeds.kt).
 * place: what a tap on the phone's notification opens there, a plugin's station ("plugin:<plugin>:<id>"); null: the app.
 * deps: a test's stand-ins for the route and the speech.
 */
export async function pushDone({ message, severity = "high", sources = [], triggerSource, origin = "pc", place = null, cfg }, { route = pickRoute, voice = deliverVoice } = {}) {
  const quiet = cfg?.silentMode || inMuteWindow(cfg);
  const speak = !quiet && origin !== "phone" && (await route({ severity, cfg })) === "voice";
  const id = insertProactiveMessage({
    severity, triggerSource, message, route: quiet ? "chat" : "phone", sources, origin, place, dispatchedAt: speak ? null : new Date().toISOString(),
  });
  if (!quiet) emitPhoneReady();
  if (!speak) return { id, route: quiet ? "chat" : "phone", spoken: false };
  try {
    const audioPath = await voice({ id, message });
    setProactiveAudioPath(id, audioPath);
    emitVoiceReady({ id, audioPath });
    return { id, route: "phone", spoken: true };
  } catch (e) {
    console.warn("[proactive] TTS failed, the notice stays on the phone and in the chat:", e.message);
    markProactiveDispatched(id);
    return { id, route: "phone", spoken: false, error: e.message };
  }
}

/**
 * Take a `decision` from the brain module and route + persist it. Returns the
 * inserted row id and chosen route. Caller is the trigger / scheduler glue —
 * it should NOT await TTS playback; voice is delivered async via long-poll.
 */
export async function dispatchProactiveDecision({ decision, triggerSource, cfg }) {
  const { message, severity, sources, pictures = [] } = decision;
  const route = await pickRoute({ severity, cfg });

  if (route === "voice") {
    // Insert FIRST (so we get a stable id for the audio filename), then
    // synthesize, then patch the row with audioPath. Companion long-poll
    // skips rows whose audioPath is still null until it lands.
    const id = insertProactiveMessage({
      severity, triggerSource, message, route: "voice", sources, audioPath: null, pictures,
    });
    try {
      const audioPath = await deliverVoice({ id, message });

      setProactiveAudioPath(id, audioPath);
      emitVoiceReady({ id, audioPath });
      return { id, route, audioPath };
    } catch (e) {
      console.warn("[proactive] TTS failed, falling back to chat:", e.message);
      setProactiveRoute(id, "chat");
      return { id, route: "chat", error: e.message };
    }
  }

  // 'chat' or 'silent' — both are visible in the dashboard message history,
  // dispatched immediately (no further delivery step).
  const id = insertProactiveMessage({
    severity, triggerSource, message, route, sources, pictures,
    dispatchedAt: new Date().toISOString(),
  });
  if (route === "phone") emitPhoneReady();
  return { id, route };
}
