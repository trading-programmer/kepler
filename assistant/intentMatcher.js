// Bare voice commands answered without the LLM: music control (when the Spotify plugin is active and connected) and
// the time. The patterns cover every language the owner may speak; the reply is in the owner's language.

import { isPluginActive } from '../core/plugins.js';
import { phrase } from '../core/i18n.js';
import { locale, timezone } from '../core/identity.js';

const PHRASES = {
  en: { paused: 'Music paused.', resumed: 'Music is playing again.', next: 'Next song.', previous: 'Previous song.', time: "It's {time}." },
  de: { paused: 'Musik pausiert.', resumed: 'Musik läuft weiter.', next: 'Nächster Song.', previous: 'Vorheriger Song.', time: 'Es ist {time} Uhr.' },
};

// The spoken forms of each command, per language.
const PATTERNS = {
  pauseMusic: {
    en: /^(pause|stop(\s+the)?\s+music|music\s+off|pause\s+(the\s+)?music)$/i,
    de: /^(stopp?(\s+die)?\s+musik|musik\s+(aus|stop))$/i,
  },
  resumeMusic: {
    en: /^(play|resume|resume\s+(the\s+)?music|play\s+(the\s+)?music|music\s+on)$/i,
    de: /^(weiter(\s+spielen)?|musik\s+an)$/i,
  },
  skipTrack: {
    en: /^(skip|next\s+(song|track)|skip\s+(the\s+)?(song|track))$/i,
    de: /^(nächster\s+song)$/i,
  },
  previousTrack: {
    en: /^(previous(\s+(song|track))?|go\s+back)$/i,
    de: /^(zurück|vorheriger\s+song)$/i,
  },
  whatTime: {
    en: /^(what\s+time\s+is\s+it|what's\s+the\s+time|time)$/i,
    de: /^(wie\s+spät\s+ist\s+es|uhrzeit|wieviel\s+uhr)$/i,
  },
};

const spotify = () => import('../integrations/spotify/playback.js');

const INTENTS = [
  { name: 'pauseMusic', requiresSpotify: true, handler: async () => { await (await spotify()).pause(); return { reply: phrase(PHRASES, 'paused'), toolsUsed: ['spotifyControl'] }; } },
  { name: 'resumeMusic', requiresSpotify: true, handler: async () => { await (await spotify()).resume(); return { reply: phrase(PHRASES, 'resumed'), toolsUsed: ['spotifyControl'] }; } },
  { name: 'skipTrack', requiresSpotify: true, handler: async () => { await (await spotify()).skipNext(); return { reply: phrase(PHRASES, 'next'), toolsUsed: ['spotifyControl'] }; } },
  { name: 'previousTrack', requiresSpotify: true, handler: async () => { await (await spotify()).skipPrevious(); return { reply: phrase(PHRASES, 'previous'), toolsUsed: ['spotifyControl'] }; } },
  {
    name: 'whatTime',
    requiresSpotify: false,
    handler: async () => {
      const time = new Date().toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', timeZone: timezone() });
      return { reply: phrase(PHRASES, 'time', { time }), toolsUsed: [] };
    },
  },
];

async function spotifyReady() {
  if (!isPluginActive('spotify')) return false;
  const { isConnected } = await import('../integrations/spotify/oauth.js');
  return isConnected();
}

export async function matchIntent(transcript) {
  // The transcriber ends a sentence with its mark ("What time is it?"), and no pattern allows one.
  const text = transcript.trim().replace(/[.!?…,;:]+$/u, "").trim();
  const words = text.split(/\s+/);
  if (words.length > 8) return { matched: false };

  for (const intent of INTENTS) {
    if (!Object.values(PATTERNS[intent.name]).some(p => p.test(text))) continue;
    if (intent.requiresSpotify && !(await spotifyReady())) continue;
    try {
      const result = await intent.handler();
      console.log(`[intent] matched '${intent.name}' for: "${transcript}"`);
      return { matched: true, ...result };
    } catch (e) {
      console.error(`[intent] ${intent.name} handler failed:`, e.message);
      return { matched: false };
    }
  }
  return { matched: false };
}
