// What of an answer the assistant says aloud: the words before the first list or heading. A recipe, a packing list,
// numbered steps stay on the screen; the voice stops there and says where the rest is instead of reading it out.

import { phrase } from "../core/i18n.js";

const PHRASES = {
  en: { writtenHint: "I've written the rest into the chat." },
  de: { writtenHint: "Den Rest hab ich dir in den Chat geschrieben." },
};

// Month names a date line ("1. October") starts with after its number, per language: such a line is no numbered step.
const MONTHS = {
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  de: ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"],
};
const MONTH_NAMES = [...new Set(Object.values(MONTHS).flat())].join("|");

/** A line that starts a written block: a bullet, a numbered step (not a date), a heading, or a bold label line ("**Ingredients:**"). */
const WRITTEN_LINE = new RegExp(`^\\s*(?:[-•*+]\\s|\\d+[.)]\\s(?!(?:${MONTH_NAMES})\\b)|#{1,6}\\s|\\*\\*[^*\\n]+\\*\\*:?\\s*$)`);

// What the voice says instead of the written part, in the owner's language.
export const writtenHint = () => phrase(PHRASES, "writtenHint");

/**
 * Splits a text at its first written line: `spoken` is what comes before it,
 * `written` whether the text reached one — from then on nothing more of the
 * answer is spoken. A line ending in a colon right before the block
 * ("Ingredients:", "Here are the steps:") only announces what is not read out and
 * is dropped with it.
 */
export function splitSpoken(text) {
  let offset = 0;
  for (const line of text.split("\n")) {
    if (WRITTEN_LINE.test(line)) return { spoken: text.slice(0, offset).replace(/[^\n]*:\s*$/, ""), written: true };
    offset += line.length + 1;
  }
  return { spoken: text, written: false };
}

/** The whole answer as it is spoken in one piece: the part before the first written block, and the hint when there is one. */
export function spokenText(text) {
  const cut = splitSpoken(text);
  return cut.written ? `${cut.spoken.trim()} ${writtenHint()}`.trim() : text;
}
