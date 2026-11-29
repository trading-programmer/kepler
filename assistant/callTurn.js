// assistant/callTurn.js — the phone call about an urgent session question (the phone app rings for a card with
// urgent: true). The chat agent needs 10-15 s before its first word, far too long on a phone, so the call's turns
// (chatId "dashboard:call:<cardId>") take a fast path in /api/voice/ask-stream: the opening ("call:start") speaks the
// question straight from the card, and an answer that names an option goes to the card at once. Only real questions
// reach the agent, with the call's context in front.

import { openCards, answerCard, deckState } from "./deck.js";
import { phrase } from "../core/i18n.js";
import { ownerFirstName, languageName } from "../core/identity.js";

const PHRASES = {
  en: {
    filler: "One moment, let me check.",
    answered: "That question is already answered. Thanks, I'll hang up.",
    aSession: "a session",
    question: "question",
    urgentQuestion: "urgent question",
    option: "Option {n}: {text}.",
    opening: "{owner}, {kind} from {target}: {question} {options} What do you say?",
    passedOn: "Got it: {pick}. I'll pass it on to {target}.",
  },
  de: {
    filler: "Moment, ich schau kurz nach.",
    answered: "Die Frage ist schon beantwortet. Danke, ich leg auf.",
    aSession: "einer Session",
    question: "Frage",
    urgentQuestion: "dringende Frage",
    option: "Option {n}: {text}.",
    opening: "{owner}, {kind} von {target}: {question} {options} Was sagst du?",
    passedOn: "Alles klar: {pick}. Ich geb's an {target} weiter.",
  },
};

export const CALL_START = "call:start";
export const callFiller = () => phrase(PHRASES, "filler");

const CALL_RE = /^dashboard:call:([a-z0-9]+)$/;
export const callCardId = (chatId) => CALL_RE.exec(String(chatId ?? ""))?.[1] ?? null;

const norm = (s) => String(s ?? "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")
  .replace(/[^a-z0-9ß ]+/g, " ").replace(/\s+/g, " ").trim();

// The words a spoken answer is read by, per language the owner may answer in (all of them count: a call may switch).
// Written as norm() leaves them: lower case, no diacritics.
const WORDS = {
  en: {
    ordinals: [["1", "first", "one"], ["2", "second", "two"], ["3", "third", "three"], ["4", "fourth", "four"]],
    questions: ["what", "why", "how", "which", "can", "who", "when", "where"],
    qualifiers: ["but", "not", "if", "unless", "only", "before", "after", "except"],
    yes: ["yes", "yeah"],
    no: ["no", "nope"],
  },
  de: {
    ordinals: [["eins", "erste[nrs]?"], ["zwei", "zweite[nrs]?"], ["drei", "dritte[nrs]?"], ["vier", "vierte[nrs]?"]],
    questions: ["was", "wie", "warum", "wieso", "weshalb", "welche[nrs]?", "wer", "wo", "wann", "kannst", "koennen", "konnen", "erklar", "erklaer", "heisst", "heißt"],
    qualifiers: ["aber", "erst", "nicht", "wenn", "ausser", "außer", "sondern", "nur", "bevor", "danach"],
    yes: ["ja"],
    no: ["nein"],
  },
};
const langs = Object.values(WORDS);
const alt = (list) => `\\b(${list.join("|")})\\b`;
const ORDINALS = [0, 1, 2, 3].map((i) => new RegExp(alt(langs.flatMap((l) => l.ordinals[i]))));
const QUESTION_WORDS = new RegExp(`^(${langs.flatMap((l) => l.questions).join("|")})\\b`);
// An answer that says more than its option ("yes, but in two hours"): the option alone would lose it, so the agent
// hears it whole.
const QUALIFIER = new RegExp(alt(langs.flatMap((l) => l.qualifiers)));
const SIGN = Object.fromEntries(langs.flatMap((l) => [...l.yes.map((w) => [w, 1]), ...l.no.map((w) => [w, -1])]));
const YES_NO = new RegExp(`^(${Object.keys(SIGN).join("|")}) `);
const core = (o) => norm(o).replace(YES_NO, "");
const SHORT = 3;

// The option a spoken answer picks, or null: its words ("yes today"), its words without the yes/no ("do it today"),
// and in a short answer its number ("the second", "option 1") or a bare yes/no when exactly one option starts with it.
// A question never picks one, nor an answer whose yes/no says the opposite of the option ("yes the second" for "No,
// tomorrow") or that says more than the option ("yes, but in two hours" must not pick "two").
export function matchOption(transcript, options = []) {
  const raw = String(transcript ?? "");
  const t = norm(raw);
  if (!t || !options.length || raw.includes("?") || QUESTION_WORDS.test(t) || t.split(" ").length > 12) return null;
  const words = t.split(" ");
  const confirmed = (pick) => {
    const rest = ` ${t} `.replace(` ${norm(pick)} `, " ").replace(` ${core(pick)} `, " ");
    const said = SIGN[words[0]] ?? 0, meant = SIGN[norm(pick).split(" ")[0]] ?? 0;
    return QUALIFIER.test(rest) || (said && meant && said !== meant) ? null : pick;
  };
  const byText = options.filter((o) => norm(o) && ` ${t} `.includes(` ${norm(o)} `));
  if (byText.length === 1) return confirmed(byText[0]);
  // Its words without a leading yes/no: "Mach heute noch" picks "Ja, heute noch".
  const byCore = options.filter((o) => core(o).length >= 4 && ` ${t} `.includes(` ${core(o)} `));
  if (byCore.length === 1) return confirmed(byCore[0]);
  if (words.length > SHORT) return null;
  const byNumber = options.filter((_, i) => ORDINALS[i]?.test(t));
  if (byNumber.length === 1) return confirmed(byNumber[0]);
  if (SIGN[words[0]]) {
    const starts = options.filter((o) => norm(o).split(" ")[0] === words[0]);
    if (starts.length === 1) return confirmed(starts[0]);
  }
  return null;
}

// One turn of a call: { reply } to speak and end the turn, or { agentPrompt } for the chat agent (the caller speaks
// callFiller() first).
export function callTurn(cardId, transcript) {
  const card = openCards().find((c) => c.id === cardId);
  if (!card) return { reply: phrase(PHRASES, "answered") };
  // Who asks: the repo of the session the card is bound to.
  const target = deckState().find((s) => s.id === card.session)?.repo ?? phrase(PHRASES, "aSession");
  const kind = phrase(PHRASES, card.urgent ? "urgentQuestion" : "question");
  const options = card.options.map((o, i) => phrase(PHRASES, "option", { n: i + 1, text: o })).join(" ");
  const owner = ownerFirstName();
  if (transcript === CALL_START) return { reply: phrase(PHRASES, "opening", { owner, kind, target, question: card.question, options }) };
  const picked = matchOption(transcript, card.options);
  if (picked) {
    answerCard(cardId, picked);
    return { reply: phrase(PHRASES, "passedOn", { pick: picked, target }) };
  }
  const list = card.options.map((o, i) => `Option ${i + 1}: ${o}.`).join(" ");
  return {
    agentPrompt: `(A phone call with ${owner} about the ${card.urgent ? "urgent " : ""}question from ${target}: "${card.question}" ${list} `
      + `Answer briefly, spoken, in ${languageName()}. As soon as ${owner} decides, ask them to say the option: the call `
      + `passes it on to ${target}.)
${transcript}`,
  };
}
