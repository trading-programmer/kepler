// Pictures and films on Kepler One, on its right side: always the last one only. A film stands still until the owner says so. From the
// open session (a page's picture, showMedia), or the assistant's own (drawSketch, showPicture).
import crypto from "node:crypto";

// Playing: every word has to be one of these, so "start the video call with Ben" goes on to whom it is meant for. Its size and "away" are
// whole phrases: "make the picture larger" may well be work for the session that made it. T: the thing that stands there.
const set = (s) => new Set(s.split(" "));
const WORDS = {
  en: {
    fill: set("the that this it please now can you could to me again and ok okay then a"), video: "video|film|movie|clip|recording", image: "picture|image|photo|screenshot|sketch|drawing",
    play: set("play playing start starting resume continue run go on"), pause: set("pause paused stop stopping halt hold"), again: set("beginning restart start over from"), begins: /\b(?:from the (?:beginning|start)|restart|start over)\b/, show: set("show back"),
    alone: /^play(?: it)?$/, on: /^(?:go on|continue|resume)$/, halt: /^(?:pause|stop|halt|hold|(?:pause|stop|hold) it)$/,
    big: "(?:(?:(?:show|make)(?: me)? )?(?:the )?T (?:large|big|full ?screen)|full ?screen)", small: "(?:(?:go )?back|small(?: again)?|(?:make )?(?:the )?T small(?: again)?|(?:close|end|leave|exit) full ?screen)", hide: "(?:(?:hide|close) (?:the )?T|(?:the )?T (?:away|off))",
  },
  de: {
    fill: set("das den die dieses diesen es bitte mal jetzt kannst du mir uns nochmal wieder noch einmal und ok okay dann doch lass mach"), video: "video|film|clip|aufnahme", image: "bild|foto|screenshot|skizze|zeichnung",
    play: set("spiel spiele spielen abspielen ab starte start starten laufen los play weiter weiterspielen weiterlaufen fortsetzen an"), pause: set("pause pausiere pausieren stopp stop stoppe stoppen anhalten halt halte"), again: set("von vorne vorn anfang neu"), begins: /(?:^| )von (?:vorne?|anfang|neu(?:em)?)(?: |$)/, show: set("zeig zeige zeigen her einblenden"),
    alone: /^(?:play|abspielen|spiele?(?: es| das)? ab)$/, on: /^(?:weiter|weiterspielen|mach weiter)$/, halt: /^(?:pause|stopp?|anhalten|halt(?: an)?)$/,
    big: "(?:(?:(?:zeige?|mach)(?: mir)? )?(?:das |den |die )?T (?:ganz )?(?:groß|gross|im vollbild|auf dem ganzen (?:bild)?schirm)|(?:im |ins )?vollbild)", small: "(?:(?:geh )?zurück|(?:wieder )?klein|(?:mach )?(?:das |den |die )?T (?:wieder )?klein|vollbild (?:aus|beenden|verlassen|schließen))", hide: "(?:(?:das |den |die )?T (?:weg|aus|ausblenden|schließen|zu)|blende? (?:das |den |die )?T aus)",
  },
};
// The recognition writes a short order in English now and then, whatever the owner speaks ("Video abspielen" as "Video playing").
export const orderIn = (text, o) => orderOf(text, o) ?? (o.language === "en" ? null : orderOf(text, { ...o, language: "en" }));
const POLITE = /^(?:bitte|please|mal|jetzt|now|ok|okay)$/, ASKED = /^(?:kannst|can|could)$/;

// kind: "video" or "image"; state: a film's, still, playing, paused or ended; there: whether it stands there, or is only the last one;
// big: whether it fills the screen: "back" is back from that then; halted: the owner has just stopped the film, so "go on" is for it.
// → "play", "again", "pause", "big", "small", "hide", "show", or null where it is anything else.
export function orderOf(text, { language = "en", name = "", kind, state = "still", there = true, big = false, halted = false } = {}) {
  const called = name.toLowerCase(), w = (String(text ?? "").toLowerCase().match(/[\p{L}']+/gu) ?? []).filter((x) => x !== called), g = WORDS[language] ?? WORDS.en, t = w.filter((x) => !POLITE.test(x)).join(" ");
  if (!w.length || w.length > 9 || (/\?\s*$/.test(String(text)) && !ASKED.test(w[0]))) return null;
  const film = kind === "video", things = set(g[kind].replace(/\|/g, " ")), has = (s) => w.some((x) => s.has(x)), only = (...sets) => has(things) && w.every((x) => things.has(x) || g.fill.has(x) || sets.some((s) => s.has(x)));
  if (!there) return has(g.show) && only(g.show) ? "show" : null;
  const is = (phrase) => new RegExp(`^${phrase.replace(/\bT\b/g, `(?:${g[kind]})`)}$`, "u").test(t);
  if (big && is(g.small)) return "small";
  if (is(g.big)) return "big";
  if (is(g.hide)) return "hide";
  if (!film) return null;
  // Without its name only what can mean nothing else.
  if (state === "playing" && g.halt.test(t)) return "pause";
  if (state !== "playing" && g.alone.test(t)) return "play";
  if (state === "paused" && halted && g.on.test(t)) return "play";
  if (!only(g.play, g.pause, g.again)) return null;
  if (g.begins.test(w.join(" "))) return "again";
  return has(g.pause) ? "pause" : has(g.play) ? "play" : null;
}

const HALTED_MS = 60_000; // so long after the owner stopped it a bare "go on" is meant for the film
// tell(message): to the page; language(), name(): the assistant's; asked(): whether the session waits for an answer of the owner's.
export function createShows({ tell, language, name, asked = () => false, clock = Date.now, log = console }) {
  let haltedAt = -Infinity;
  let of = null, now = null, last = null; // of: whose it is, a session's id or "talk"; now: { id, kind, name, key, state, big, file, type }; last: the last one, also where it is not shown
  const quit = () => { if (!now) return; const was = now; now = null; if (was.file) tell({ type: "show", show: null }); was.done?.(); };
  function put(show, get) {
    quit();
    const mine = now = { id: show.id, kind: show.kind, name: show.name ?? "", key: crypto.randomBytes(8).toString("hex"), state: "still", big: false };
    haltedAt = -Infinity;
    Promise.resolve(() => now === mine).then(get).then((f) => {
      if (now !== mine) { f.done?.(); return; }
      Object.assign(mine, f);
      tell({ type: "show", show: { key: mine.key, kind: mine.kind, name: mine.name } });
    }).catch((e) => { if (now !== mine) return; now = null; log.warn(`[one] what was shown is not there: ${e.message}`); });
  }
  return {
    // The last one somebody showed, looked at again and again: { id, kind, name, fresh }, null for none; get(still) → { file, type, done? },
    // still(): whether it is wanted yet.
    // One that is not fresh stands there only if it did already, or when asked for.
    from(whose, show, get) {
      if (of !== whose) { quit(); last = null; of = whose; }
      if (!show || last?.show.id === show.id) return;
      if (show.looked && now?.kind === "video" && ["playing", "paused"].includes(now.state)) return; // only looked at by the session itself: the owner's film goes on
      last = { show, get };
      if (show.fresh) put(show, get); else quit();
    },
    // Done at once, and nothing else comes of it. → { rests }: whether a film speaks now, so nobody has to be listened to; null: it was no such order.
    order(text) {
      if (!last) return null;
      const what = orderIn(text, { language: language(), name: name(), kind: last.show.kind, state: now?.state, there: !!now, big: !!now?.big, halted: clock() - haltedAt < HALTED_MS && !asked() });
      if (!what) return null;
      if (what === "show") { if (!now) put(last.show, last.get); } else if (what === "hide") quit(); else { if (what === "big" || what === "small") now.big = what === "big"; tell({ type: "film", to: what }); }
      haltedAt = what === "pause" ? clock() : -Infinity;
      return { rests: what === "play" || what === "again" };
    },
    // "Stop" said to everything that sounds. → whether a film was playing.
    halt() { const plays = now?.state === "playing"; if (plays) { haltedAt = clock(); tell({ type: "film", to: "pause" }); } return plays; },
    // The page was loaded anew.
    again() { if (!now?.file) return; Object.assign(now, { state: "still", big: false }); tell({ type: "show", show: { key: now.key, kind: now.kind, name: now.name } }); },
    // The page's own word: still, playing, paused, ended, big, small, or gone with what stood beside it.
    is(key, state) { if (now?.key !== key) return; if (state === "gone") { quit(); return; } if (state === "big" || state === "small") now.big = state === "big"; if (["still", "playing", "paused", "ended"].includes(state)) now.state = state; },
    of: () => of,
    // The last one, and whether it stands there.
    last: () => last && { kind: last.show.kind, there: !!now },
    file: (key) => (now?.file && now.key === key ? { file: now.file, type: now.type } : null),
    end() { quit(); of = last = null; },
  };
}
