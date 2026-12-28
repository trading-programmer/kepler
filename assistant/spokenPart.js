// What of an answer the assistant says aloud: the words before the first list, heading, table or code. A recipe, a packing
// list, numbered steps stay on the screen; the voice stops there and says where the rest is instead of reading it out. A line
// of dashes ends what is heard, too, as in a session (assistant/heardAnswer.js): the words above it say what stands below.

import { phrase } from "../core/i18n.js";

const PHRASES = {
  en: { writtenHint: "I've written the rest into the chat.", onScreen: "You can see the rest up here." },
  de: { writtenHint: "Den Rest hab ich dir in den Chat geschrieben.", onScreen: "Den Rest siehst du hier oben." },
};

// Month names a date line ("1. October") starts with after its number, per language: such a line is no numbered step.
const MONTHS = {
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  de: ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"],
};
const MONTH_NAMES = [...new Set(Object.values(MONTHS).flat())].join("|");

/** A line that starts a written block: a bullet, a numbered step (not a date), a heading, a table's row, code, or a bold label line ("**Ingredients:**"). */
const WRITTEN_LINE = new RegExp(`^\\s*(?:[-•*+]\\s|\\d+[.)]\\s(?!(?:${MONTH_NAMES})\\b)|#{1,6}\\s|\\||\`\`\`|\\*\\*[^*\\n]+\\*\\*:?\\s*$)`);
const RULE = /^\s*(?:-{3,}|\*{3,})\s*$/;

// What the voice says instead of the written part, in the owner's language. onScreen: Kepler One shows it (assistant/one/).
export const writtenHint = (onScreen = false) => phrase(PHRASES, onScreen ? "onScreen" : "writtenHint");

/**
 * Splits a text at its first written line: `spoken` is what comes before it,
 * `written` whether the text reached one — from then on nothing more of the
 * answer is spoken. A sentence ending in a colon right before the block
 * ("Ingredients:", "Here are the steps:") only announces what is not read out and
 * is dropped with it. `told`: it ended at a line of dashes, no hint is needed.
 */
const ANNOUNCES = /(?<=^|\n|[.!?…]["'”)]?\s+)[^\n.!?…]*:\s*$/;
export function splitSpoken(text) {
  let offset = 0;
  for (const line of text.split("\n")) {
    if (RULE.test(line) && text.slice(0, offset).trim()) return { spoken: text.slice(0, offset), written: true, told: true };
    if (WRITTEN_LINE.test(line)) return { spoken: text.slice(0, offset).replace(ANNOUNCES, ""), written: true };
    offset += line.length + 1;
  }
  return { spoken: text, written: false };
}

// The start of a line that may turn out to be a written one once more of it is there ("1" of "1. Boil", or of "1. October").
const MAY_BE_WRITTEN = /^\s*(?:[-•*+#|]|`{1,2}$|```|\d{1,3}(?:[.)]|$))/;

/** splitSpoken of a text still being written: what may be a written line, or announce one, waits until that is clear. */
export function spokenSoFar(text, ended) {
  if (ended) return splitSpoken(text);
  const line = text.lastIndexOf("\n") + 1, cut = splitSpoken(text.slice(0, line));
  if (cut.written) return cut;
  return { spoken: (MAY_BE_WRITTEN.test(text.slice(line)) ? text.slice(0, line) : text).replace(ANNOUNCES, ""), written: false };
}

/** The whole answer as it is spoken in one piece: the part before the first written block, and the hint when there is one. */
export function spokenText(text) {
  const cut = splitSpoken(text);
  return cut.told ? cut.spoken.trim() : cut.written ? `${cut.spoken.trim()} ${writtenHint()}`.trim() : text;
}
