// "Help", said to Kepler One: what one can say right now, over whatever stands there; "back", or just talking on, and it is gone. Only what is
// understood where the owner is, with a session of theirs in the examples. docs/kepler-one.md has all of it.
import { phrase } from "../../core/i18n.js";
import { escapeHtml } from "../../setup/markdown.js";
import { afterCall } from "./shown.js";

// say_…: what one says, several with | between them; does_…: what comes of it.
const PHRASES = {
  en: {
    title: "What you can say", back: "Say: back",
    start: "With {name}", session: "In this session", ask: "It waits for your permission", choice: "It waits for your answer", stands: "What stands there", menu: "On the main menu", always: "Always",
    say_talk: "What's on today?", does_talk: "{name} answers",
    say_askone: "Ask {one} how far it is", does_askone: "{name} asks the session, you need not open it",
    say_tell: "Tell {one} to run the tests", does_tell: "{name} passes it on",
    say_direct: "How far are you?", does_direct: "goes to the session, like all else you say",
    say_leave: "Back", does_leave: "to {name} again",
    say_aside: "{name}, what time is it?", does_aside: "goes to {name}, the session stays open",
    say_allow: "Yes, I allow that now, please|No", does_allow: "it goes on, or leaves it",
    say_denybut: "No, take the other folder", does_denybut: "it does it the way you say",
    say_pick: "The second one", does_pick: "one of the answers, or say it in your own words",
    say_read: "Further down|Further up|To the beginning", does_read: "reads on",
    say_name: "{one}", does_name: "the name is enough to open it",
    say_image: "Picture large|Hide the picture", does_image: "\"back\" makes a large one small again",
    say_imageback: "Show the picture again", does_imageback: "brings it back",
    say_play: "Play the video|Stop the video|Restart the video", does_play: "it plays only when you say so",
    say_video: "Video large|Hide the video", does_video: "\"back\" makes a large one small again",
    say_videoback: "Show the video again", does_videoback: "brings it back",
    say_menu: "Main menu", does_menu: "all sessions at a glance",
    say_open: "Open session {one}", does_open: "opens it", does_openany: "opens it, whichever computer it runs on",
    say_switch: "Switch", does_switch: "to the one that waits for you, else to the one before",
    say_cut: "{name}", does_cut: "interrupts what is being said",
    say_close: "Close Kepler One", does_close: "ends all of this here",
  },
  de: {
    title: "Was du sagen kannst", back: "Sag: zurück",
    start: "Mit {name}", session: "In dieser Session", ask: "Sie wartet auf deine Erlaubnis", choice: "Sie wartet auf deine Antwort", stands: "Was da steht", menu: "Im Hauptmenü", always: "Immer",
    say_talk: "Was steht heute an?", does_talk: "{name} antwortet dir",
    say_askone: "Frag {one}, wie weit sie ist", does_askone: "{name} fragt die Session, du musst sie nicht öffnen",
    say_tell: "Sag {one}, sie soll die Tests laufen lassen", does_tell: "{name} gibt es weiter",
    say_direct: "Wie weit bist du?", does_direct: "geht an die Session, wie alles andere auch",
    say_leave: "Zurück", does_leave: "wieder zu {name}",
    say_aside: "{name}, wie spät ist es?", does_aside: "geht an {name}, die Session bleibt offen",
    say_allow: "Ja, ich erlaube dir das jetzt|Nein", does_allow: "sie macht weiter, oder sie lässt es",
    say_denybut: "Nein, nimm den anderen Ordner", does_denybut: "sie macht es so, wie du sagst",
    say_pick: "Die zweite", does_pick: "eine der Antworten, oder sag es mit eigenen Worten",
    say_read: "Weiter runter|Weiter hoch|Zum Anfang", does_read: "blättert darin",
    say_name: "{one}", does_name: "der Name reicht, dann geht sie auf",
    say_image: "Bild groß|Bild weg", does_image: "mit „zurück“ wird ein großes wieder klein",
    say_imageback: "Zeig das Bild nochmal", does_imageback: "holt es wieder her",
    say_play: "Video starten|Video stoppen|Video von vorne", does_play: "es läuft nur, wenn du es sagst",
    say_video: "Video groß|Video weg", does_video: "mit „zurück“ wird ein großes wieder klein",
    say_videoback: "Zeig das Video nochmal", does_videoback: "holt es wieder her",
    say_menu: "Hauptmenü", does_menu: "alle Sessions auf einen Blick",
    say_open: "Öffne Session {one}", does_open: "macht sie auf", does_openany: "macht sie auf, egal auf welchem Computer sie läuft",
    say_switch: "Wechsel", does_switch: "zu der, die auf dich wartet, sonst zu der davor",
    say_cut: "{name}", does_cut: "unterbricht, was gerade gesagt wird",
    say_close: "Kepler One beenden", does_close: "macht hier alles zu",
  },
};

// Eleven rows are all a screen holds: six on the left, five on the right.
// session: whether one is open; ask: "rights", "choice" or null, what it waits for; menu: whether the overview stands there; text: whether there is
// something to read on in; show: { kind, there } the last picture or film, or null; sessions: their titles, the open one left out; several: more than
// one Kepler; cuts: whether its name is heard over its voice. → [{ group, rows: [{ key, say: [phrases], does }] }], what is of here first.
export function helpOf({ name, session = false, ask = null, menu = false, text = false, show = null, sessions = [], several = false, cuts = false }) {
  const one = sessions.filter((t) => t.length > 2 && t.length < 19 && t.toLowerCase() !== name.toLowerCase()).sort((a, b) => a.length - b.length)[0];
  const row = (key, does = key) => ({ key, say: phrase(PHRASES, `say_${key}`, { name, one }).split("|"), does: phrase(PHRASES, `does_${does}`, { name, one }) });
  const group = (key, rows) => ({ group: phrase(PHRASES, key, { name }), rows: rows.filter(Boolean) });
  return [
    ask === "rights" ? group("ask", [row("allow"), row("denybut"), row("leave")]) : ask ? group("choice", [row("pick"), row("aside"), row("leave")])
      : session ? group("session", [row("direct"), row("aside"), row("leave")]) : menu ? group("menu", [one && row("name"), row("leave")]) : group("start", [row("talk"), one && row("askone"), one && row("tell")]),
    (text || show) && group("stands", [text && row("read"), ...(!show ? [] : show.there ? [show.kind === "video" && row("play"), row(show.kind)] : [row(`${show.kind}back`)])]),
    group("always", [!menu && row("menu"), one && row("open", several ? "openany" : "open"), row("switch"), cuts && row("cut"), row("close")]),
  ].filter(Boolean);
}
// What is of here on the left, what always holds on the right.
export function helpHtml(where) {
  const all = helpOf(where), html = ({ group, rows }) => `<h2>${escapeHtml(group)}</h2>${rows.map((r) => `<p>${r.say.map((s) => `<b>${escapeHtml(s)}</b>`).join("")}<span>${escapeHtml(r.does)}</span></p>`).join("")}`;
  return `<h1>${escapeHtml(phrase(PHRASES, "title"))}<em>${escapeHtml(phrase(PHRASES, "back"))}</em></h1><div>${all.slice(0, -1).map(html).join("")}</div><div>${html(all.at(-1))}</div>`;
}

// ── the words for it ── Said for itself: "help me with the build" is work for somebody.
const AROUND = /^(?:(?:bitte|mal|jetzt|ok|okay|und|dann|doch|please|now|and|then) )+|(?: (?:bitte|mal|jetzt|doch|please|now))+$/g;
// In a session only what nobody would say to it; the rest there with the assistant's name before it.
const PLAINLY = { en: /^(?:show me the help|help|what (?:can|could) i say(?: here| now)?)$/, de: /^(?:zeig mir (?:die )?hilfe|hilfe|was kann ich (?:(?:hier|alles|jetzt|denn) )*sagen)$/ };
const WANTED = {
  en: /^(?:(?:show|open)(?: me)? )?(?:the )?(?:help|manual|(?:all )?(?:the )?commands)$|^what (?:can|could) i (?:say|tell you)(?: here| now)?$|^(?:which|what) commands (?:are there|do you (?:know|have|understand)|can i (?:say|use))(?: here)?$/,
  de: /^(?:(?:zeige?|öffne|mach)(?: mir)?(?: bitte| mal)* )?(?:die |das )?(?:hilfe|handbuch|befehlsliste|(?:alle |alle meine )?befehle)(?: (?:an|auf|her|anzeigen|zeigen|öffnen|aufmachen))?$|^was kann ich (?:(?:hier|alles|jetzt|dir|denn|so) )*sagen$|^welche (?:befehle|kommandos) (?:(?:gibt es|gibts|gibt's|kennst du|verstehst du|hast du|habe ich|kann ich)(?: (?:hier|alle|alles|denn|sagen|benutzen))*)$/,
};
const LEFT = {
  en: /^(?:(?:go )?back|close|hide|thanks|thank you|(?:the )?help (?:away|off)|(?:close|hide|end) (?:the )?help)$/,
  de: /^(?:(?:(?:geh|wieder) )*zurück|schließen|zumachen|ausblenden|weg|weg damit|danke|(?:die )?hilfe (?:weg|aus|zu|schließen|zumachen|ausblenden|beenden)|schließe? (?:die )?hilfe|mach (?:die )?hilfe (?:weg|aus|zu))$/,
};
// name: the assistant's, said before it, or something it was misheard as and a comma. Written in English now and then, whatever the owner speaks.
const spoken = (text, words, { language = "en", name = "" } = {}) => {
  const called = name.toLowerCase(), plain = (t) => (String(t ?? "").toLowerCase().match(/[\p{L}']+/gu) ?? []).filter((x) => x !== called).join(" ").replace(AROUND, ""), t = plain(text);
  return [words[language], words.en].some((r) => r?.test(t));
};
export function helpWanted(text, { session = false, ...o } = {}) {
  const t = String(text ?? ""), called = !!o.name && new RegExp(`^\\s*(?:hey |hallo |hello )?${o.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(t);
  return spoken(t.replace(/^\s*\p{L}+,\s+/u, ""), session && !called ? PLAINLY : WANTED, o);
}
export const helpLeft = (text, o) => [text, afterCall(text)].some((t) => t && spoken(t, LEFT, o));
