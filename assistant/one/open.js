// "Open session web-app", said to Kepler One: it is there at once, no model is asked, on whichever of the owner's Keplers it runs.
// It stays until they say "back" or open another one. What this does not understand goes to the assistant as ever.
import { phrase } from "../../core/i18n.js";
import { nearest } from "../sessionList.js";
import { menuWanted } from "./menu.js";
import { afterCall } from "./shown.js";
import { levenshtein } from "../sttCorrect.js";

const PHRASES = {
  en: { open: "{title}.", working: "{title}, still at work.", asks: "{title}. It waits for your answer.", which: "{title} is there on {keplers}. Which one?", and: " and on ", several: "Which one: {names}?", or: " or ", none: "Nobody is waiting right now." },
  de: { open: "{title}.", working: "{title}, arbeitet noch.", asks: "{title}. Die wartet auf deine Antwort.", which: "{title} gibt es auf {keplers}. Welche meinst du?", and: " und auf ", several: "Welche denn, {names}?", or: " oder ", none: "Da wartet gerade keine." },
};
const PENDING_MS = 45_000;
const FIRST = "(?:(?:bitte|mal|jetzt|und|okay|ok|so|dann|gut|please|now|and|then|well)[,.]?\\s+)*";
const ASKS = {
  en: [
    `^${FIRST}(?:can you\\s+|could you\\s+)?(?:open|show(?: me)?|go(?: over)? to|switch(?: over)? to|take me to)\\s+(?:the\\s+)?session\\s+(?:called\\s+)?(.+)$`,
    `^${FIRST}(?:can you\\s+|could you\\s+)?(?:open|show(?: me)?|go(?: over)? to|switch(?: over)? to|take me to)\\s+(?:the\\s+)?(.+?)\\s+session$`,
  ],
  de: [
    `^${FIRST}(?:(?:kannst|könntest) du\\s+(?:mir\\s+)?(?:bitte\\s+|mal\\s+)*)?(?:öffne|zeige?|geh|gehe|wechsle|wechsel|spring|nimm|mach)?\\s*(?:(?:mir|bitte|mal|jetzt|doch|die|der|zur|zu|in|rüber|andere)\\s+)*sess?ion\\s+(.+?)(?:\\s+(?:auf|aufmachen|öffnen|anzeigen|zeigen|an))?$`,
  ],
};
// "Switch to web-app", without the word: only where one is called just so, or its name stands on the screen. "Go to main" may be
// about a branch.
const TO = "zu[rm]?\\s+", MIND = "(?:(?:mal|bitte|jetzt|rüber|mir)\\s+)*";
const LOOSE = {
  en: [new RegExp(`^${FIRST}(?:can you\\s+|could you\\s+)?(?:switch|go|jump|change)(?: over)? to\\s+(?:the\\s+)?(.+)$`, "iu")],
  de: [new RegExp(`^${FIRST}(?:wechsel|wechsle|gehe?|springe?)\\s+${MIND}${TO}(.+?)$`, "iu"), new RegExp(`^${FIRST}(?:kannst|könntest) du\\s+${MIND}${TO}(.+?)\\s+(?:wechseln|gehen|springen)$`, "iu"), new RegExp(`^${FIRST}${TO}(.+?)\\s+(?:wechseln|gehen|springen)$`, "iu")],
};
// "Switch", and nothing more: to the one that stands beside the clock, or back to the one before.
const SWITCH = {
  en: /^(?:(?:please|now|and|ok|okay)[,.]?\s+)*(?:switch|change|next)(?:\s+(?:the|to|over|other|next|session|sessions|one|please|now))*$/i,
  de: /^(?:(?:bitte|mal|jetzt|und|ok|okay|dann)[,.]?\s+)*(?:(?:wechsel|wechsle|wechseln)(?:\s+(?:bitte|mal|jetzt|rüber|die|zur|in|andere|anderen|nächste|nächsten|session|sessions))*|(?:die\s+|zur\s+)?(?:nächsten?|anderen?)\s+session(?:\s+bitte)?|(?:die\s+)?session\s+wechseln)$/i,
};
export const switchWanted = (text, { language = "en", name = "" } = {}) => (SWITCH[language] ?? SWITCH.en).test(spokenTo(text, name));
// What was said, without the assistant's name before it (of one called Kepler, "Kepler One" is not its name) and the sentence's end.
function spokenTo(text, name) {
  let t = String(text ?? "").trim().replace(/[.!?…]+$/, "").replace(/[„“"”']/g, "");
  if (name) t = t.replace(new RegExp(`^(?:hey |hallo |hello )?${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\s+one\\b)[,.!]*\\s+`, "iu"), "");
  return t;
}
// The verb has to be there somewhere: "Session Kepler" alone may be about it.
const VERB = { en: /./, de: /\b(?:zeige?|geh|gehe|wechsle|wechsel|spring|nimm|mach|aufmachen|anzeigen|zeigen)\b|öffne/i };
// On the overview a name is enough: "web-app", "web-app on Den", "show me web-app".
const LEAD = { en: "please|now|and|ok|okay|then|show|me|open|go|switch|change|to|over|take|the|session", de: "bitte|mal|jetzt|und|ok|okay|dann|doch|zeige?|mir|öffne|gehe?|wechsel|wechsle|spring|nimm|mach|zu|zum|zur|in|rüber|die|der|das|den|session" };
const TAIL = { en: "please|now|session", de: "bitte|mal|jetzt|auf|aufmachen|öffnen|anzeigen|zeigen|session" };
function onlyNamed(text, { language, name, names }) {
  const l = LEAD[language] ? language : "en", t = spokenTo(text, name).replace(/[,;]/g, " ").replace(/\s+/g, " ").replace(new RegExp(`^(?:(?:${LEAD[l]}) )+`, "iu"), "").replace(new RegExp(`(?: (?:${TAIL[l]}))+$`, "iu"), "").trim();
  if (t.length < 3 || t.split(" ").length > 7 || bare(t) === bare(name)) return null;
  return { ...named(t, names), alone: bare(t) === bare(text) || bare(t) === bare(spokenTo(text, name)) };
}
const bare = (s) => String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// names: of the owner's Keplers, "on Den" at its end says which; name: the assistant's, said before it. → { title, kepler, whole? } or null.
export function sessionWanted(text, { language = "en", name = "", names = [] } = {}) {
  let t = spokenTo(text, name);
  t = t.replace(/,?\s+(?:bitte|please)$/i, "");
  const lang = ASKS[language] ? language : "en";
  if (!/sess?ion/i.test(t)) { const m = LOOSE[lang].map((r) => r.exec(t)?.[1]).find(Boolean); return m ? { ...named(m, names), whole: true } : null; }
  if (!VERB[lang].test(t)) return null;
  if (lang === "de" && /\bin (?:der|die) sess?ion\b/i.test(t) && !/\b(?:geh|gehe|wechsle|wechsel|spring)\b/i.test(t)) return null; // "zeig in der Session die Kamera" is said to it
  const said = ASKS[lang].map((a) => new RegExp(a, "iu").exec(t)?.[1]).find(Boolean);
  return said ? named(said, names) : null;
}
function named(said, names) {
  const w = said.split(/\s+/), last = (w.at(-1) ?? "").toLowerCase();
  const k = w.length > 1 && names.find((n) => { const x = n.toLowerCase(); return x === last || (last.length > 3 && x[0] === last[0] && levenshtein(x, last) <= (x.length > 5 ? 2 : 1)); }); // "Scarlet", "Toni"
  if (!k) return { title: said.trim(), kepler: null };
  const title = w.slice(0, -1).join(" ").replace(/\s+(?:(?:auf|von|bei|on|from|at)(?:\s+(?:dem|the))?)$/i, "").trim();
  return { title, kepler: k };
}

// "Close Kepler One", also out of a session: no model is asked, and the session does not get it for an order.
const CLOSE = {
  en: /^(?:(?:please|now|and|ok|okay|can you|could you)\s+)*(?:(?:close|end|quit|stop|leave|exit|turn off|switch off)\s+(?:the\s+)?kepler one|kepler one\s+(?:off|close|end))(?:\s+(?:please|now))*$/i,
  de: /^(?:(?:bitte|jetzt|so|und|ok|okay|dann|mal|bitte mal|kannst du|könntest du|du kannst)\s+)*(?:(?:beende|schließe?|mach)\s+(?:(?:bitte|mal|jetzt)\s+)*kepler one(?:\s+(?:bitte|jetzt|wieder))*(?:\s+(?:zu|aus))?|kepler one\s+(?:(?:bitte|jetzt|wieder)\s+)*(?:beenden|schließen|zumachen|ausmachen|aus|zu))(?:\s+(?:bitte|jetzt))*$/i,
};
const closes = (t, language) => [t, afterCall(t)].some((x) => x && [CLOSE[language], CLOSE.en].some((r) => r?.test(x))) && !/^mach (?:bitte |mal |jetzt )*kepler one$/i.test(t);

// talks: sessionTalk; keplers() → [{ id, name }], this one with the id null; language(), name(): the assistant's; named(): the
// sessions whose names stand beside the clock, { id, title }; listed(): all that stand on the overview, null while it is not there.
export function createOpener({ talks, keplers, language, name, named: onScreen = () => [], listed = () => null, now = Date.now }) {
  let pending = null; // { title, at }: the same name on two Keplers, asked which; { of, at }: one of these
  // → null where it is something else, or { reply, line }: what is said to it, and whom the owner speaks to from now on.
  return async function opens(place, text) {
    const all = keplers(), names = all.map((k) => k.name), open = pending && now() - pending.at < PENDING_MS ? pending : null;
    pending = null;
    if ((!/\?\s*$/.test(text) || /^(?:kannst|könntest|can|could)\b/i.test(spokenTo(text, name()))) && closes(spokenTo(text, name()).replace(/,/g, ""), language())) return { reply: "", line: null, close: true };
    if ([text, afterCall(text)].some((t) => t && menuWanted(t, { language: language(), name: name() }))) { talks.leave(place); return { reply: "", line: null, home: true }; }
    const menu = listed();
    if (menu && bare(text) !== bare(name()) && talks.leaves(text) === "") return { reply: "", line: null, start: true }; // back from it is back at the assistant
    let want = sessionWanted(text, { language: language(), name: name(), names });
    if (!want && open?.title) {
      const said = bare(text).split(" "), hit = all.filter((k) => said.includes(bare(k.name)));
      if (hit.length === 1 && said.length < 9) want = { title: open.title, kepler: hit[0].name };
    }
    // The one that waits, or has answered; of several the owner says which.
    const switches = !want && switchWanted(text, { language: language(), name: name() });
    let id = !want && open?.of ? nearest(open.of, text)[0]?.id ?? null : null;
    if (switches) {
      const there = onScreen(), before = talks.before(place);
      if (there.length > 1) { pending = { of: there, at: now() }; return { reply: phrase(PHRASES, "several", { names: there.map((s) => s.title).join(", ").replace(/, ([^,]*)$/, `${phrase(PHRASES, "or")}$1`) }), line: null }; }
      id = there[0]?.id ?? before;
      if (!id) return { reply: phrase(PHRASES, "none"), line: null };
    }
    if (id) { const r = await talks.open(place, { id }); return r && answered(r); }
    if (!want && menu) want = onlyNamed(text, { language: language(), name: name(), names });
    // One word and nothing else may be anything: "Nein" sounds like "Main". It has to stand in a name just so.
    if (want?.alone && !bare(want.title).includes(" ") && !menu.some((s) => ` ${bare(s.title)} `.includes(` ${bare(want.title)} `))) want = null;
    if (!want) return null;
    const on = want.kepler && all.find((k) => k.name.toLowerCase() === want.kepler.toLowerCase());
    const r = await talks.open(place, { title: want.title, ...(on && { kepler: on.id }), ...(menu ? { whole: menu.map((s) => s.id) } : want.whole && { whole: onScreen().map((s) => s.id) }) });
    if (!r) return null;
    if (r.which) {
      pending = { title: r.title, at: now() };
      return { reply: phrase(PHRASES, "which", { title: r.title, keplers: r.which.map((id) => all.find((k) => k.id === id)?.name ?? "?").join(phrase(PHRASES, "and")) }), line: null };
    }
    return answered(r);
  };
  function answered(r) { return { reply: phrase(PHRASES, r.asks ? "asks" : r.status === "working" ? "working" : "open", { title: r.title }), line: r.line }; }
}
