// A session on Kepler One that waits for the owner's permission: "allow" lets it go on, "no" does not, "no, do it another way" tells
// it how. A bare yes is not enough, somebody in the room may have meant somebody else.
import { phrase } from "../../core/i18n.js";

// None of these holds a word that allows: out of a television it may be heard again.
const PHRASES = {
  en: {
    allowed: "Alright, it goes on.", denied: "Alright, it does not.", told: "I told it.", back: "{said} You are back at {title}.", unsure: "A yes is not enough here. What to say is on the screen.",
    waits: "It cannot answer right now, it waits for you. What to say is on the screen.", other: "Something else is there now. Have a look at it first.", more: "It goes on below. Have a look at the end first.",
    cut: "That is too long for the screen, it only works in the session itself.", voice: "That was not enough to know your voice. Please say the whole sentence, in one go.", none: "Anybody could have said that. In a session, beside Hands-free, you can have me hear only you.", failed: "I could not check whose voice that was. Please say it once more.", first: "The session has to be open for that. Open it first.",
  },
  de: {
    allowed: "Alles klar, sie macht weiter.", denied: "Gut, dann lässt sie es.", told: "Hab ich ihr gesagt.", back: "{said} Du bist wieder bei {title}.", unsure: "Ein Ja reicht hier nicht. Was du sagen musst, steht auf dem Schirm.",
    waits: "Die kann gerade nicht antworten, die wartet auf dich. Was du sagen musst, steht auf dem Schirm.", other: "Da steht jetzt was anderes. Schau es dir erst kurz an.", more: "Da geht es unten noch weiter. Schau dir erst das Ende an.",
    cut: "Das ist zu lang für den Schirm, das geht nur in der Session selbst.", voice: "Daran habe ich deine Stimme nicht sicher erkannt. Sag bitte den ganzen Satz, in einem Zug.", none: "Das kann jeder gesagt haben. In einer Session, neben Hands-free, stellst du ein, dass ich nur dich höre.", failed: "Ich konnte nicht prüfen, wessen Stimme das war. Sag es bitte nochmal.", first: "Dafür muss die Session offen sein. Mach sie erst auf.",
  },
};
const WORDS = {
  en: {
    fill: "yes yeah yep ok okay sure please i it that this now then hereby fine alright them to", say: "allow allowed approve approved permit permitted", not: "no not don't dont never", may: null,
    yes: /^(?:yes|yeah|yep|ok|okay|sure|fine|do it|go|go ahead)(?:[,\s]+(?:yes|please|do it))*$/i,
    no: /^(?:no|nope|deny|denied|don't(?: allow(?: it| that)?)?|do not allow(?: it| that)?|not allowed|stop)(?:[,\s]+(?:no|thanks|please))*$/i,
    noBut: /^(?:no|nope|don't|do not)\b[,.]?\s+(.+)$/i,
  },
  de: {
    fill: "ja yeah yes jo jep ok okay klar gut bitte ich es das dies ihr ihm dir dann hier so gerne jetzt mal hiermit alles", say: "erlaub erlaube erlauben erlaubt erlaubs genehmige genehmigen genehmigt freigeben freigegeben", not: "nein nicht nie niemals",
    may: /^(?:(?:ja|jo|jep|ok|okay|klar|gut|dann)[,.]?\s+)*(?:du darfst|(?:sie|er) darf)(?:\s+(?:es|das|gerne|jetzt))*\s+(?:machen|tun|ausführen)$/i, // "du darfst das" is said to anybody
    yes: /^(?:ja|yeah|yes|jo|jep|jawohl|ok|okay|klar|gut|genau|passt|mach|mach das|mach mal|los)(?:[,\s]+(?:ja|bitte|gerne|klar|mach|das|mal|okay))*$/i,
    no: /^(?:nein|ne|nee|nö|nicht (?:er ?lauben|erlaubt)|ablehnen|abgelehnt|lehn(?:e)? (?:das |es )?ab|verbieten|verboten|auf keinen fall|lass das|stopp?)(?:[,\s]+(?:nein|danke|bitte|nicht|das))*$/i,
    noBut: /^(?:nein|ne|nee|nö)\b[,.]?\s+(.+)$/i,
  },
};

// name: the assistant's, said before it. → { allow: true }, { allow: false, message? }, { unsure: true } for a bare yes, or null.
export function decisionOf(text, { language = "en", name = "" } = {}) {
  if (/\?[^\p{L}\p{N}]*$/u.test(String(text ?? ""))) return null; // asked, not said
  let t = String(text ?? "").trim().replace(/[.!?…]+$/, "");
  if (name) t = t.replace(new RegExp(`^(?:hey |hallo |hello )?${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[,.!]*\\s+`, "iu"), "");
  const w = WORDS[language] ?? WORDS.en, set = (k) => w[k].split(" "), said = t.toLowerCase().replace(/\ber laub/g, "erlaub").match(/[\p{L}']+/gu) ?? [];
  // Every word has to be one of these, one of them says it, and it does not begin as a question does ("erlaubt ihr das").
  if (said.length && said.length < 10 && said.some((x) => set("say").includes(x)) && said.every((x) => ["fill", "say", "not"].some((k) => set(k).includes(x)))) {
    if (said.some((x) => set("not").includes(x))) return { allow: false };
    return /^erlaubt$/.test(said[0]) && said.length > 1 ? null : { allow: true };
  }
  if (w.may?.test(t)) return { allow: true };
  if (w.no.test(t)) return { allow: false };
  if (w.yes.test(t)) return { unsure: true };
  const but = w.noBut.exec(t);
  return but ? { allow: false, message: but[1].trim() } : null;
}

// talks: sessionTalk; seenBy(start): the permission that stood on the screen when the owner began to speak (talk.js).
// → decide(place, text, { start, sure }): null where no permission is waited for there or the words are for leaving (with none open
// "I allow it" goes nowhere while one waits for that: the assistant would give it to one that nobody has read), else
// { reply, line, changed }: line, whom the owner speaks to from now on. sure: true, or why it is not known to be their voice: false (too short, or another's), "none" (Kepler knows no voice), "failed".
export function createDecider({ talks, seenBy, language, name }) {
  return async function decide(place, text, { start = Date.now(), sure = true } = {}) {
    const waits = await talks.waitsAt(place);
    if (!waits && !talks.idAt(place) && decisionOf(text, { language: language(), name: name() })?.allow && (await talks.overview()).some((s) => s.rights)) return { reply: phrase(PHRASES, "first"), line: null };
    if (!waits || talks.leaves(text) !== null) return null;
    const only = (key) => ({ reply: phrase(PHRASES, key), line: waits.line, changed: true });
    const d = decisionOf(text, { language: language(), name: name() });
    if (!d) return only("waits");
    if (d.unsure) return only("unsure");
    const seen = seenBy(start), ask = seen && waits.asks.find((a) => a.id === seen.id);
    if (!ask) return only("other");
    if (d.allow && ask.cut) return only("cut");
    if (d.allow && !seen.whole) return only("more");
    if (d.allow && sure !== true) return only(sure || "voice");
    let r;
    try { r = await talks.allow(place, ask.id, d); } catch (e) { if (!/no longer open|not open on a big screen/.test(e.message)) throw e; return only("other"); }
    const said = phrase(PHRASES, d.allow ? "allowed" : d.message ? "told" : "denied");
    return { reply: r.back ? phrase(PHRASES, "back", { said, title: r.back.title }) : said, line: r.back ?? (r.left ? null : waits.line), changed: true };
  };
}
