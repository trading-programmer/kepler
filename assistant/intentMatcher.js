// Bare voice commands answered without the LLM: Spotify started on the phone (when its plugin is active), music control
// (when it is connected too) and the time. The patterns cover every language the owner may speak; the reply is in the owner's language.

import { isPluginActive } from '../core/plugins.js';
import { phrase } from '../core/i18n.js';
import { locale, timezone } from '../core/identity.js';

const PHRASES = {
  en: { paused: 'Music paused.', resumed: 'Music is playing again.', started: 'Spotify is playing on your phone.', noPhone: 'I cannot reach your phone right now.', notStarted: 'Spotify did not start on your phone.', next: 'Next song.', previous: 'Previous song.', time: "It's {time}." },
  de: { paused: 'Musik pausiert.', resumed: 'Musik läuft weiter.', started: 'Spotify läuft auf deinem Handy.', noPhone: 'Ich erreiche dein Handy gerade nicht.', notStarted: 'Spotify ist auf deinem Handy nicht angesprungen.', next: 'Nächster Song.', previous: 'Vorheriger Song.', time: 'Es ist {time} Uhr.' },
};

// The spoken forms of each command, per language.
const PATTERNS = {
  startSpotify: {
    en: /^((please\s+)?(play|start|resume)\s+(some\s+)?(music\s+(on|with)\s+)?spotify(\s+please)?|spotify\s+on)$/i,
    de: /^((bitte\s+)?(spiele?|starte?|mach)\s+((mal|bitte|wieder)\s+)*(musik\s+(auf|mit|über)\s+)?spotify(\s+(an|ab|weiter|bitte))*|spotify\s+(an|starten|abspielen|weiter))$/i,
  },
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
  {
    // The play key on the phone itself: no Spotify account needed here, and it also starts an app that is closed.
    name: 'startSpotify',
    requiresPlugin: 'spotify',
    handler: async () => {
      const { playOnPhone } = await import('../integrations/spotify/phone.js');
      try {
        await playOnPhone();
        return { reply: phrase(PHRASES, 'started'), silent: true, toolsUsed: ['startSpotifyOnPhone'] };
      } catch (e) {
        if (!e.code) throw e;
        console.warn(`[intent] Spotify on the phone: ${e.message}`);
        return { reply: phrase(PHRASES, e.code === 'PHONE_FAILED' ? 'notStarted' : 'noPhone'), toolsUsed: ['startSpotifyOnPhone'] };
      }
    },
  },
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

// active: whether a plugin is on (a test's own).
export async function matchIntent(transcript, { active = isPluginActive } = {}) {
  // The transcriber ends a sentence with its mark ("What time is it?"), and no pattern allows one.
  const text = transcript.trim().replace(/[.!?…,;:]+$/u, "").trim();
  const words = text.split(/\s+/);
  if (words.length > 8) return { matched: false };

  for (const intent of INTENTS) {
    if (!Object.values(PATTERNS[intent.name]).some(p => p.test(text))) continue;
    if (intent.requiresPlugin && !active(intent.requiresPlugin)) continue;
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
