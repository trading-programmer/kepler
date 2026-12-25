// "Pause", with nothing named: whichever player runs, across the plugins that have one (core/pluginContext.js playing()).
// Two at once is the owner's to decide. "Go on" then means the one paused last.

import { contributions } from "../core/plugins.js";

const RECENT_MS = 60 * 60_000;
let last = null; // { key, at }: what was paused here last

export const playersOf = () => contributions("playing");

// → true, false, or null where it cannot tell. One that fails cannot tell.
const stateOf = (p) => Promise.resolve().then(() => p.playing()).catch((e) => { console.warn(`[playing] ${p.key} did not say whether it plays: ${e.message}`); return null; });

// → { paused: label, onPhone? }, { ask: [labels] } where more than one may be meant, or { none: true }. One that cannot tell
// is meant only when no other is known to play.
export async function pausePlaying({ players = playersOf(), now = Date.now() } = {}) {
  let meant = players;
  if (players.length > 1) {
    const states = await Promise.all(players.map(stateOf)), on = (s) => players.filter((_, i) => states[i] === s);
    meant = on(true).length ? on(true) : on(null);
  }
  if (!meant.length) return { none: true };
  if (meant.length > 1) return { ask: meant.map((p) => p.label()) };
  const done = await meant[0].pause();
  last = { key: meant[0].key, at: now };
  return { paused: meant[0].label(), key: meant[0].key, ...done };
}

// The one paused here a short while ago, null when there is none.
export const pausedLately = ({ players = playersOf(), now = Date.now() } = {}) => (last && now - last.at < RECENT_MS && players.find((p) => p.key === last.key)) || null;
export async function resumePaused(opts = {}) {
  const p = pausedLately(opts);
  if (!p) return { none: true };
  const done = await p.resume();
  last = null;
  return { resumed: p.label(), key: p.key, ...done };
}
export const resetPlayingForTests = () => { last = null; };
