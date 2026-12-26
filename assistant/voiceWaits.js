// A voice choice made before what it needs is here: speaking on this computer without a voice, listening or the phone's
// microphone on it without the speech model. Kepler keeps the choice while that downloads, whatever becomes of the page it
// was made on, and saves it once it can hold. In memory only: a restart ends the download as well.

import { getConfig } from "../core/config.js";
import { language } from "../core/identity.js";
import { offlineStt } from "./sttLocal.js";
import { localTts } from "./ttsLocal.js";

const LOOK_MS = 1000;

// The offline voice to speak with: the one set, else the first that can speak, one in the owner's language before the
// others. null: none can. A voice that only stands in for a live one is not offered (ttsLocal.js choices).
export function voiceToSpeak() {
  const tts = localTts(), set = getConfig().voice?.tts?.localVoice ?? null, mine = language();
  if (set && !tts.problem(set)) return set;
  const can = tts.choices().filter((v) => !tts.problem(v.id));
  return (can.find((v) => v.language?.startsWith(mine)) ?? can[0])?.id ?? null;
}

// path → value: the choice; ready: whether it can hold now; possible: whether a download on this computer can make it.
const listens = { ready: () => !offlineStt().problem(), possible: () => offlineStt().support().ok };
const NEEDS = {
  "voice.tts.provider": { value: "local", ready: () => voiceToSpeak() !== null, possible: () => localTts().support().ok || localTts().live.support().ok !== false },
  "voice.stt.provider": { value: "local", ...listens },
  "voice.stt.phone": { value: "kepler", ...listens },
};

const waits = new Map(); // path → { save, failed }
let timer = null;

// Whether this choice has to wait: what it needs is not here, and can be downloaded.
export const mustWait = (path, value) => NEEDS[path]?.value === value && !NEEDS[path].ready() && NEEDS[path].possible();
export const waiting = () => Object.fromEntries([...waits.keys()].map((path) => [path, NEEDS[path].value]));

export function waitFor(path, save) {
  waits.set(path, { save, failed: false });
  timer ??= setInterval(settleWaits, LOOK_MS);
  timer.unref?.();
}

// Another choice was made meanwhile.
export function dropWait(path) {
  waits.delete(path);
  if (!waits.size) { clearInterval(timer); timer = null; }
}

// What can hold by now is saved: every second while something waits, and before a page is told how the download stands. A
// save that fails is tried again.
export function settleWaits() {
  for (const [path, w] of [...waits]) {
    if (!NEEDS[path].ready()) continue;
    try { w.save(); } catch (e) {
      if (!w.failed) console.warn(`[voice] ${path} could not be saved, it is tried again: ${e.message}`);
      w.failed = true;
      continue;
    }
    dropWait(path);
    console.log(`[voice] ${path} is ${NEEDS[path].value} now: what it needs is downloaded`);
  }
}
