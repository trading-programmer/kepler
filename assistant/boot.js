// How Kepler comes up on the screen (the page's side: vscode-extension/media/boot.js): the first orbit opened after a start
// gets the start sequence with what is true of this Kepler — how much it remembers, which systems run, whose mind and whose
// voice —, and Kepler opens that orbit itself when nobody else does.

import { spawn } from "node:child_process";
import path from "node:path";
import { isAtPc } from "../core/atPc.js";
import { getConfig } from "../core/config.js";
import { countMemories } from "../core/db/knowledge.js";
import { phrase } from "../core/i18n.js";
import { assistantName } from "../core/identity.js";
import { chatModel } from "../core/llm.js";
import { activePlugins } from "../core/plugins.js";
import { isSetUp } from "../core/setupState.js";
import { KEPLER_VERSION } from "../core/version.js";
import { repoNames } from "./atlas/git.js";
import { borrowedLabel } from "./keplers/voice.js";
import { bootSoundOn } from "./bootSound.js";
import { inMeetingNow } from "./calendarSync.js";
import { orbitTheme } from "./orbitHost.js";
import { inMuteWindow } from "./proactiveDispatcher.js";
import { openingFor, partOfDay } from "./screensaver.js";
import { localTts } from "./ttsLocal.js";
import { ttsConfig } from "./tts.js";

const PHRASES = {
  en: { none: "Everything is ready.", one: "One session is waiting for you.", more: "{n} sessions are waiting for you." },
  de: { none: "Alles ist bereit.", one: "Eine Session wartet auf dich.", more: "{n} Sessions warten auf dich." },
};
const OPEN_AFTER_MS = 5000; // an orbit that is open already asks for its page again within this, and none is opened

const settings = () => { const s = getConfig().start ?? {}; return { sequence: s.sequence !== false, openOrbit: s.openOrbit !== false }; };

let shown = false, asked = false; // since this start: the sequence played, a browser wanted the orbit
export const bootShown = () => { shown = true; };
export const orbitAsked = () => { asked = true; };
export const _forgetForTests = () => { shown = asked = false; };

// "claude-opus-5-6" → "Opus 5.6"; any other id as it is.
function modelName(id) {
  const x = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-|\[|$)/.exec(String(id ?? ""));
  return x ? `${x[1][0].toUpperCase()}${x[1].slice(1)} ${x[2]}${x[3] ? `.${x[3]}` : ""}` : String(id ?? "");
}

// Who speaks, as it is told: { text, unit }, or null without a voice.
function voice() {
  const conf = ttsConfig(), lent = borrowedLabel();
  if (conf.provider === "none") return null;
  if (lent) return { text: lent, unit: "from another Kepler" };
  if (conf.provider !== "local") return { text: conf.provider === "openai" ? conf.voice : "ElevenLabs", unit: conf.provider === "openai" ? "OpenAI" : "" };
  const v = localTts().voices().find((x) => x.id === conf.voice);
  return v ? { text: v.label, unit: v.live ? "live, on this computer" : "on this computer" } : null;
}

// What the sequence shows, or null when it is not due: switched off, already seen since this start, or the setup not done.
// The sessions and today's meetings are the page's own to add.
export function bootStory(now = new Date()) {
  const s = settings();
  return shown || !s.sequence || !isSetUp() ? null : storyNow(now);
}
// This Kepler in names and numbers, for the start sequence and for Kepler One (one/pages.js).
export function storyNow(now = new Date()) {
  const cfg = getConfig(), onCopilot = cfg.llm?.chatProvider === "copilot", repos = repoNames(cfg.atlas?.repos ?? []).length, v = voice();
  return {
    name: assistantName(), version: KEPLER_VERSION, facts: countMemories(), sound: bootSoundOn(cfg) && !inMuteWindow(cfg) && !inMeetingNow(),
    greeting: openingFor(partOfDay(now)).text, lines: Object.fromEntries(["none", "one", "more"].map((k) => [k, phrase(PHRASES, k, { n: "{n}" })])),
    theme: orbitTheme(),
    systems: activePlugins().map((p) => p.manifest.name),
    mind: onCopilot ? { text: cfg.copilot?.model ? modelName(cfg.copilot.model) : "Copilot", unit: "GitHub Copilot" } : { text: modelName(chatModel(cfg)), unit: "Claude" },
    ...(repos && { atlas: repos }), ...(v && { voice: v }),
  };
}

// The orbit in a window of its own once Kepler is up: only after a real start (not one of its own, KEPLER_AGAIN), with
// somebody at the computer, and when no browser asks for it by itself.
export function openOrbitSoon({ env = process.env, platform = process.platform, port = 8081, wait = OPEN_AFTER_MS, atPc = isAtPc, open = openApp } = {}) {
  const screen = platform === "win32" || platform === "darwin" || !!(env.DISPLAY || env.WAYLAND_DISPLAY);
  if (!settings().openOrbit || env.KEPLER_NO_BROWSER || env.KEPLER_AGAIN || !screen) return null;
  const there = platform === "linux" ? null : Promise.resolve(atPc()).catch(() => null); // asked now: the answer may take seconds
  return new Promise((resolve) => setTimeout(async () => {
    const go = !asked && (await there) !== false;
    if (go) open(port);
    resolve(go);
  }, wait));
}
function openApp(port) {
  const child = spawn(process.execPath, [path.resolve("scripts", "open-app.mjs"), "/", "--running", String(port)], { stdio: "ignore", detached: true, windowsHide: true });
  child.on("error", (e) => console.warn(`[kepler] the orbit was not opened: ${e.message}`));
  child.unref();
}
