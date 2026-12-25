// Bare voice commands answered without the LLM: Spotify started on the phone, music control (both when the Spotify plugin
// is active) and the time. The patterns cover every language the owner may speak; the reply is in the owner's language.

import { isPluginActive } from '../core/plugins.js';
import { pausePlaying, pausedLately, playersOf, resumePaused } from './playing.js';
import { phrase } from '../core/i18n.js';
import { locale, timezone } from '../core/identity.js';

const PHRASES = {
  en: { paused: 'Music paused.', resumed: 'Music is playing again.', started: 'Spotify is playing on your phone.', noPhone: 'I cannot reach your phone right now.', notStarted: 'Spotify did not start on your phone.', notDone: 'That did not work on your phone.', next: 'Next song.', previous: 'Previous song.', time: "It's {time}.", pausedOne: '{it} paused.', resumedOne: '{it} goes on.', nothing: 'Nothing is playing right now.', which: 'Which one shall I pause, {it}?', or: ' or ' },
  de: { paused: 'Musik pausiert.', resumed: 'Musik läuft weiter.', started: 'Spotify läuft auf deinem Handy.', noPhone: 'Ich erreiche dein Handy gerade nicht.', notStarted: 'Spotify ist auf deinem Handy nicht angesprungen.', notDone: 'Das hat auf deinem Handy nicht geklappt.', next: 'Nächster Song.', previous: 'Vorheriger Song.', time: 'Es ist {time} Uhr.', pausedOne: '{it} pausiert.', resumedOne: '{it} läuft weiter.', nothing: 'Es läuft gerade nichts.', which: 'Was soll ich pausieren, {it}?', or: ' oder ' },
};

// The spoken forms of each command, per language.
const PATTERNS = {
  startSpotify: {
    en: /^((please\s+)?(play|start|resume)\s+(some\s+)?(music\s+(on|with)\s+)?spotify(\s+please)?|spotify\s+on)$/i,
    de: /^((bitte\s+)?(spiele?|starte?|mach)\s+((mal|bitte|wieder)\s+)*(musik\s+(auf|mit|über)\s+)?spotify(\s+(an|ab|weiter|bitte))*|spotify\s+(an|starten|abspielen|weiter))$/i,
  },
  // With nothing named: whichever player runs.
  pause: { any: /^(bitte\s+|please\s+)?pause(\s+(bitte|please))?$/i },
  goOn: { any: /^(weiter|resume|play|go\s+on)(\s+(bitte|please))?$/i },
  pauseMusic: {
    en: /^(please\s+)?(pause|(stop|pause)(\s+the)?\s+(music|song|spotify)|turn\s+(the\s+)?(music|spotify)\s+off|turn\s+off\s+(the\s+)?(music|spotify)|(music|spotify)\s+(off|stop|pause))(\s+please)?$/i,
    de: /^(bitte\s+)?(pause|(stopp?e?|pausiere?)(\s+(mal|bitte))*(\s+die)?\s+(musik|spotify)|(mach|schalte?)(\s+(mal|bitte))*(\s+die)?\s+(musik|spotify)(\s+(mal|bitte))*\s+aus|halte?(\s+(mal|bitte))*(\s+die)?\s+musik\s+an|(die\s+)?(musik|spotify)(\s+(mal|bitte))*\s+(aus|stopp?|stoppen|pause|pausieren|anhalten|ausmachen|ausschalten))(\s+bitte)?$/i,
  },
  resumeMusic: {
    en: /^(play|resume|resume\s+(the\s+)?music|play\s+(the\s+)?music|music\s+on)$/i,
    de: /^(weiter(\s+spielen)?|spiele?(\s+(mal|bitte))*(\s+die\s+musik)?\s+weiter|(mach\s+)?(die\s+)?musik\s+(wieder\s+)?(an|weiter))(\s+bitte)?$/i,
  },
  skipTrack: {
    en: /^(skip|next\s+(song|track)|skip\s+(the\s+)?(song|track))$/i,
    de: /^((spiele?\s+)?((das|den)\s+)?(nächste[rsn]?|anderes)\s+(song|lied|titel|stück)|((das|den)\s+)?(lied|song|titel)\s+(überspringen|weiter)|überspring(e|en)?((\s+(das|den|dieses|diesen))?\s+(lied|song|titel))?)(\s+bitte)?$/i,
  },
  previousTrack: {
    en: /^(previous(\s+(song|track))?|go\s+back)$/i,
    de: /^(zurück|(spiele?\s+)?((das|den)\s+)?(vorherige[rsn]?|letzte[rsn]?|vorige[rsn]?)\s+(song|lied|titel|stück)|(ein(en)?\s+)?(lied|song|titel)\s+zurück)(\s+bitte)?$/i,
  },
  whatTime: {
    en: /^(what\s+time\s+is\s+it|what's\s+the\s+time|time)$/i,
    de: /^(wie\s+spät\s+ist\s+es|uhrzeit|wieviel\s+uhr)$/i,
  },
};

// Words of any talk too: they mean the music only a while after the owner steered it by voice.
const AMBIGUOUS = /^(weiter|zurück|go\s+back)$/i;

const voice = () => import('../integrations/spotify/voice.js');

// Done on the phone, the owner hears it (silent); what the phone could not do is said. Another failure is the LLM's to tell.
async function steer(run, said, failed, tool) {
  try {
    const { onPhone } = await run();
    return { reply: phrase(PHRASES, said), ...(onPhone && { silent: true }), toolsUsed: [tool] };
  } catch (e) {
    if (!/^(NO_PHONE|PHONE_)/.test(e.code ?? '')) throw e;
    console.warn(`[intent] Spotify on the phone: ${e.message}`);
    return { reply: phrase(PHRASES, e.code === 'PHONE_FAILED' ? failed : 'noPhone'), toolsUsed: [tool] };
  }
}
const control = (action, said) => async () => { const { music } = await voice(); return steer(() => music(action), said, action === 'play' ? 'notStarted' : 'notDone', 'spotifyControl'); };

// One player only: the music's own commands below do it as ever.
const PLAYERS = [
  {
    name: 'pause',
    when: () => playersOf().length > 1,
    handler: async () => {
      const r = await pausePlaying();
      if (r.none) return { reply: phrase(PHRASES, 'nothing'), toolsUsed: [] };
      if (r.ask) return { reply: phrase(PHRASES, 'which', { it: r.ask.join(phrase(PHRASES, 'or')) }), toolsUsed: [] };
      return { reply: phrase(PHRASES, 'pausedOne', { it: r.paused }), silent: true, toolsUsed: ['pausePlaying'] };
    },
  },
  {
    name: 'goOn',
    when: () => playersOf().length > 1 && !!pausedLately(),
    handler: async () => ({ reply: phrase(PHRASES, 'resumedOne', { it: (await resumePaused()).resumed }), silent: true, toolsUsed: ['pausePlaying'] }),
  },
];
const INTENTS = [
  ...PLAYERS,
  {
    // The play key on the phone itself: no Spotify account needed here, and it also starts an app that is closed.
    name: 'startSpotify',
    requiresPlugin: 'spotify',
    handler: async () => {
      const [{ playOnPhone }, { musicUsed }] = await Promise.all([import('../integrations/spotify/phone.js'), voice()]);
      return steer(async () => { await playOnPhone(); musicUsed(); return { onPhone: true }; }, 'started', 'notStarted', 'startSpotifyOnPhone');
    },
  },
  { name: 'pauseMusic', requiresPlugin: 'spotify', handler: control('pause', 'paused') },
  { name: 'resumeMusic', requiresPlugin: 'spotify', handler: control('play', 'resumed') },
  { name: 'skipTrack', requiresPlugin: 'spotify', handler: control('next', 'next') },
  { name: 'previousTrack', requiresPlugin: 'spotify', handler: control('previous', 'previous') },
  {
    name: 'whatTime',
    handler: async () => {
      const time = new Date().toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', timeZone: timezone() });
      return { reply: phrase(PHRASES, 'time', { time }), toolsUsed: [] };
    },
  },
];

// active: whether a plugin is on (a test's own).
export async function matchIntent(transcript, { active = isPluginActive } = {}) {
  // The transcriber ends a sentence with its mark ("What time is it?"), and no pattern allows one.
  const text = transcript.trim().replace(/[.!?…,;:]+$/u, "").trim();
  const words = text.split(/\s+/);
  if (words.length > 8) return { matched: false };

  for (const intent of INTENTS) {
    if (!Object.values(PATTERNS[intent.name]).some(p => p.test(text))) continue;
    if (intent.requiresPlugin && !active(intent.requiresPlugin)) continue;
    if (intent.when && !intent.when()) continue;
    if (intent.requiresPlugin && AMBIGUOUS.test(text) && !(await voice()).musicLately()) continue;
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
