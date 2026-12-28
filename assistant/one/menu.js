// The overview on Kepler One, when the owner calls for it: every session of their Keplers, who waits for them first, then who has answered, who works, who is
// through, and the ones asleep in a line. Each by its name, which is what one says to open it.
import { phrase } from "../../core/i18n.js";
import { escapeHtml } from "../../setup/markdown.js";
import { stateOf } from "./session.js";

const PHRASES = { en: { asleep: "Asleep", none: "No session is open." }, de: { asleep: "Schlafen", none: "Gerade ist keine Session offen." } };
const ORDER = ["asks", "done", "working", "idle"], ASLEEP = 8;
const bare = (t) => String(t ?? "").replace(/```[^]*?(?:```|$)/g, " ").replace(/[`*_|<>#]/g, "").replace(/\s+/g, " ").trim();

// all: sessionTalk.overview; done: the ids of those that have answered since; me: this Kepler's name, said where there are others.
export function menuHtml(all, { done = new Set(), me = "", now = Date.now() } = {}) {
  const several = all.some((s) => s.kepler), kind = (s) => (s.asks ? "asks" : s.status === "working" ? "working" : done.has(s.id) ? "done" : "idle");
  const awake = all.filter((s) => s.status !== "asleep").map((s) => ({ s, kind: kind(s) })).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || String(b.s.at ?? "").localeCompare(String(a.s.at ?? "")));
  const asleep = all.filter((s) => s.status === "asleep").sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")));
  const row = ({ s, kind: k }) => {
    // What it waits for, else what it said last, else what the owner asked of it.
    const line = bare(s.asks ?? s.last ?? s.said), state = stateOf({ status: s.status, since: s.since, ask: s.asks ? { rights: s.rights } : null }, now);
    return `<div class="m ${k}"><b>${escapeHtml(s.title)}</b>${several ? `<u>${escapeHtml(s.kepler ?? me)}</u>` : ""}<em>${escapeHtml(state)}</em>${line ? `<p>${escapeHtml(line)}</p>` : ""}</div>`;
  };
  const names = asleep.slice(0, ASLEEP).map((s) => escapeHtml(s.title)).join(", ");
  return `${awake.length ? awake.map(row).join("") : `<p class="none">${phrase(PHRASES, "none")}</p>`}${asleep.length ? `<p class="sleeps"><b>${phrase(PHRASES, "asleep")}</b> ${names}${asleep.length > ASLEEP ? ` +${asleep.length - ASLEEP}` : ""}</p>` : ""}`;
}

// "Overview", "main menu", "show me all sessions", said for itself: "what kind of overview?" is about something else.
// German said in one breath comes out in English now and then: "Geh ins Hauptmenü" as "Kids help menu" (heard so on 2026-12-26).
const FILL = { en: "please|i said|i want|now|me|us|the|my|to|back|again|ok|okay|and|then|show|open|go|take", de: "ich habe gesagt|ich hab gesagt|ich sagte|ich will|ich möchte|kids|gets|bitte|mal|jetzt|mir|uns|die|das|der|zur|zum|ins|in|zu|wieder|nochmal|zurück|ok|okay|und|dann|doch|zeige?|öffne|gehe?|bring|wechsel|wechsle|spring" };
const MENU = {
  en: ["(?:session )?overview(?: of (?:all )?(?:the |my )?sessions)?", "main menu", "(?:all (?:the |my )?|my )sessions", "(?:which|what) sessions (?:are there|are open|are running|do i have)(?: now| right now)?"],
  de: ["(?:session ?)?übersicht(?: (?:(?:über |von )?(?:alle|allen|aller|die|der|meine|meiner|meinen)(?: offenen)?) sessions?)?", "(?:haupt|help) ?men[üu]", "(?:alle|meine|alle meine|alle offenen) sessions", "welche sessions (?:laufen|gibt es|sind offen|sind da|habe ich|hab ich)(?: (?:gerade|jetzt|denn|noch|offen|da))*"],
};
const wanted = Object.fromEntries(Object.keys(MENU).map((l) => [l, new RegExp(`^(?:(?:${FILL[l]}) )*(?:${MENU[l].join("|")})(?: (?:bitte|mal|an|auf|please|now))*$`, "u")]));
export function menuWanted(text, { language = "en", name = "" } = {}) {
  const called = name.toLowerCase(), w = (String(text ?? "").toLowerCase().match(/[\p{L}]+/gu) ?? []).filter((x) => x !== called).join(" ").replace(/\bsesion/g, "session");
  return (wanted[language] ?? wanted.en).test(w) || wanted.en.test(w); // written in English now and then, whatever the owner speaks
}
