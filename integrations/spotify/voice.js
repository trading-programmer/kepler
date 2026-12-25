// The player's buttons by word of mouth, for the commands answered at once (assistant/intentMatcher.js) and the chat's
// spotifyControl. With a connected account they go to the device that plays, over the Web API; without one to the
// phone's own Spotify (integrations/spotify/phone.js).

import { isConnected } from "./oauth.js";
import { resume, pause, skipNext, skipPrevious, getCurrentPlayback } from "./playback.js";
import { playOnPhone, pauseOnPhone, nextOnPhone, previousOnPhone } from "./phone.js";

const API = { play: resume, pause, next: skipNext, previous: skipPrevious };
const PHONE = { play: playOnPhone, pause: pauseOnPhone, next: nextOnPhone, previous: previousOnPhone };

const RECENT_MS = 60 * 60_000;
let usedAt = -Infinity, lastAction = null;

// action: play, pause, next or previous. → { onPhone }: whether it went to the phone.
export async function music(action, { connected = isConnected(), now = Date.now() } = {}) {
  if (!Object.hasOwn(API, action)) throw new Error(`unknown music action "${action}"`);
  await (connected ? API : PHONE)[action]();
  musicUsed(now, action);
  return { onPhone: !connected };
}

// Whether the owner steered the music by voice a short while ago: "weiter" or "zurück" alone then means the music, else
// the talk.
export const musicLately = (now = Date.now()) => now - usedAt < RECENT_MS;
export const musicUsed = (now = Date.now(), action = "play") => { usedAt = now; lastAction = action; };
export const resetMusicForTests = () => { usedAt = -Infinity; lastAction = null; };

// Whether music plays; null: it cannot tell. The phone's own Spotify says nothing, so there the last word by voice counts.
export async function musicPlays({ connected = isConnected(), now = Date.now(), playback = getCurrentPlayback } = {}) {
  if (connected) return !!(await playback())?.isPlaying;
  return musicLately(now) ? lastAction !== "pause" : null;
}
