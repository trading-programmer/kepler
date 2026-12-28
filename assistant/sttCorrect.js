// What offline speech recognition's transcript goes through (assistant/sttLocal.js), pure functions: the owner's
// vocabulary read from the spelling hint, a conservative correction of near misses to it, and the guard for a transcript
// the model wrote in another script ("Стоп" for "Stop"). In the voice lab (2026-12, German phone recordings) the two took
// Parakeet's word error rate from 15 % to 7 %; beam search with hotwords was slower and put in words nobody said.

// The command words a one-word turn may be, per language (core/i18n.js keeps tables like this one beside the code that
// uses them): a transcript in another script is read as one of them. A word under four letters counts only when it is
// spelled alike (likeness()).
export const COMMAND_WORDS = {
  en: ["Stop", "Yes", "No", "Next", "Back", "Pause", "Play", "Skip", "Previous", "Cancel", "Continue"],
  de: ["Stopp", "Ja", "Nein", "Weiter", "Zurück", "Pause", "Abbrechen", "Nächster", "Uhrzeit"],
};
export const commandWords = (language) => COMMAND_WORDS[language] ?? COMMAND_WORDS.en;

const letters = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const wordsOf = (term) => term.split(/[\s-]+/).filter(Boolean);

// The names in a spelling hint: in each part between commas, the runs of capitalised words ("Alex talks to Kepler about
// Claude Code" → Alex, Kepler, Claude Code), and a part of one word whatever its case (a repository's name). The extra
// words are terms as they are.
export function vocabularyTerms(hint, extra = []) {
  const terms = [];
  for (const part of String(hint ?? "").split(/[,;]|[.!?](?=\s|$)/)) {
    const words = part.trim().split(/\s+/).filter(Boolean);
    if (words.length === 1) { terms.push(words[0]); continue; }
    let run = [];
    for (const w of [...words, ""]) {
      if (/^[\p{Lu}\p{N}]/u.test(w)) run.push(w);
      else if (run.length) { terms.push(run.join(" ")); run = []; }
    }
  }
  return [...new Set([...terms, ...extra].map((t) => t.trim()).filter((t) => letters(t).length >= 2))];
}

// An entry of the owner's word list (voice.stt.vocabulary): a word, or one with what is heard instead of it where that is too
// far off for correct() — "Wakeword = Wakeboard, weight word". → { word, heard: [...] }
export function wordEntry(entry) {
  const [word, ...rest] = String(entry ?? "").split("=");
  return { word: word.trim(), heard: rest.join("=").split(",").map((h) => h.trim()).filter(Boolean) };
}
// The text with each of those put right, whole words only, whatever their case and however they are joined.
export function misheard(text, entries) {
  const known = entries.flatMap((e) => e.heard.map((h) => ({ from: h, to: e.word }))).sort((a, b) => b.from.length - a.from.length);
  return known.reduce((t, { from, to }) => t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${wordsOf(from).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s-]+")}(?![\\p{L}\\p{N}])`, "giu"), () => to), text);
}

// Kepler One's own name, an English one that is heard as German ("Kepler ohne", "Kepler eins"). Only where the name can stand: at
// the end of what is said or before what one does with it; "Kepler ohne Plugins" is meant as it stands.
const ONE = /(?<![\p{L}\p{N}])Kepler[\s-]+(?:one|ohne|eins|1|wan|won|van|on it)(?=\s*(?:$|[.,;:!?…"“”»)])|\s+(?:bitte|jetzt|auf|zu|an|aus|öffnen|aufmachen|starten|anmachen|beenden|schließen|zumachen|ausmachen|please|now|up)(?![\p{L}\p{N}]))/giu;
export const nameOfOne = (text) => text.replace(ONE, "Kepler One");

// A word or two said alone comes out in English now and then, the owner's language or not: "Danke" as "Thank you.".
const ALONE = { de: { "thank you": "Danke", thanks: "Danke", "thank you very much": "Vielen Dank", "so look": "Zurück", "zu look": "Zurück", "help menu": "Hauptmenü", "kids help menu": "Geh ins Hauptmenü", "kepler won by empton": "Kepler One beenden" } };
// A hum, a yawn, a cleared throat: written as one of these, and nobody said anything ("Mhm" is one of them:
// whoever means yes says so). "Um" is a German word ("um … zehn Uhr", recognized in two pieces).
const NO_WORD = /^\s*(?:h+m+|m+|m+-?h+m*|ä+h*m*|ö+h*m*|u+[hm]+|e+[hr]*m+|o+h+|a+h+)[\s.,!?…]*$/i;
export function alone(text, language) {
  if (NO_WORD.test(text) && !(language === "de" && /^\s*um\b/i.test(text))) return "";
  const m = /^\s*(.+?)([.!]?)\s*$/.exec(text), own = m && ALONE[language]?.[m[1].toLowerCase()];
  return own ? own + m[2] : text;
}

// ── phonetic codes: words that sound alike share one ────────────────────────────────────────────────────────────────

// Kölner Phonetik, the German one: vowels and h fall away, similar consonants share a digit.
export function koelner(word) {
  const s = word.toUpperCase().replace(/Ä/g, "A").replace(/Ö/g, "O").replace(/Ü/g, "U").replace(/ß/g, "S").replace(/[^A-Z]/g, "");
  let codes = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i], prev = s[i - 1] ?? "", next = s[i + 1] ?? "";
    const before = (set) => next !== "" && set.includes(next);
    const after = (set) => prev !== "" && set.includes(prev);
    if ("AEIJOUY".includes(c)) codes += "0";
    else if (c === "H") continue;
    else if (c === "B") codes += "1";
    else if (c === "P") codes += before("H") ? "3" : "1";
    else if (c === "D" || c === "T") codes += before("CSZ") ? "8" : "2";
    else if ("FVW".includes(c)) codes += "3";
    else if ("GKQ".includes(c)) codes += "4";
    else if (c === "C") codes += (i === 0 ? before("AHKLOQRUX") : before("AHKOQUX") && !after("SZ")) ? "4" : "8";
    else if (c === "X") codes += after("CKQ") ? "8" : "48";
    else if (c === "L") codes += "5";
    else if (c === "M" || c === "N") codes += "6";
    else if (c === "R") codes += "7";
    else if (c === "S" || c === "Z") codes += "8";
  }
  let out = "";
  for (const ch of codes) if (ch !== out.at(-1)) out += ch;
  return out ? out[0] + out.slice(1).replace(/0/g, "") : "";
}

// American Soundex, the English one: the first letter and three digits for the consonants after it.
export function soundex(word) {
  const s = word.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase().replace(/[^A-Z]/g, "");
  if (!s) return "";
  const digit = (c) => ("BFPV".includes(c) ? "1" : "CGJKQSXZ".includes(c) ? "2" : "DT".includes(c) ? "3" : c === "L" ? "4" : "MN".includes(c) ? "5" : c === "R" ? "6" : "");
  let out = s[0], last = digit(s[0]);
  for (let i = 1; i < s.length && out.length < 4; i++) {
    const d = digit(s[i]);
    if (d && d !== last) out += d;
    if (s[i] !== "H" && s[i] !== "W") last = d; // a vowel between two alike consonants codes both; h and w do not
  }
  return out.padEnd(4, "0");
}

// A language without one here is matched by edit distance alone.
const PHONETIC = { de: koelner, en: soundex };

export function levenshtein(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

// How heard words compare with a term of as many words: "same" (spelled alike but for case and punctuation), "close"
// (the same phonetic code word by word, where the language has one, and at most one edit per four letters of the term)
// or null. A term under four letters is never close: too many words are one edit away from it.
function likeness(heard, termWords, code) {
  const h = letters(heard.join("")), t = letters(termWords.join(""));
  if (h === t) return "same";
  if (t.length < 4) return null;
  if (code && !heard.every((w, j) => code(w) === code(termWords[j]))) return null;
  return levenshtein(h, t) <= Math.max(1, Math.floor(t.length / 4)) ? "close" : null;
}

// Text → word and separator pieces; a span of words may only be joined across spaces and hyphens.
const pieces = (text) => text.match(/[\p{L}\p{N}']+|[^\p{L}\p{N}']+/gu) ?? [];
const isWord = (p) => /^[\p{L}\p{N}']/u.test(p);

/**
 * Replaces near misses of vocabulary terms, conservatively: a span of words becomes a term of as many words when it is
 * close (likeness()) — in strict mode a single word only when it is capitalised (names and, in German, nouns: lower-case
 * words are verbs, adjectives and function words) and not one of the model's common words, a span of several words only
 * when one of them is right already ("Cloud Code" → "Claude Code"). Not strict (the guard's command words), any close
 * word is taken and one spelled alike gets the term's spelling.
 * @param {string} text
 * @param {string[]} terms
 * @param {{ language?: string, commonWords?: Set<string>, strict?: boolean }} [opts]
 * @returns {{ text: string, replaced: { from: string, to: string }[] }}
 */
export function correct(text, terms, { language = "en", commonWords = new Set(), strict = true } = {}) {
  const code = PHONETIC[language] ?? null;
  const ps = pieces(text);
  const replaced = [];
  const byLength = [...terms].sort((a, b) => wordsOf(b).length - wordsOf(a).length);
  for (let i = 0; i < ps.length; i++) {
    if (!isWord(ps[i])) continue;
    for (const term of byLength) {
      const tw = wordsOf(term);
      // The span: tw.length words from piece i, joined only by whitespace or hyphens.
      const idx = [i];
      for (let k = i + 1; idx.length < tw.length && k + 1 < ps.length; k += 2) {
        if (!/^[\s-]+$/.test(ps[k]) || !isWord(ps[k + 1])) break;
        idx.push(k + 1);
      }
      if (idx.length < tw.length) continue;
      const span = idx.map((k) => ps[k]);
      const like = likeness(span, tw, code);
      if (!like) continue;
      if (like === "close" && strict) {
        if (span.length === 1 && (!/^\p{Lu}/u.test(span[0]) || commonWords.has(span[0].toLowerCase()))) continue;
        if (span.length > 1 && !span.some((w, j) => letters(w) === letters(tw[j]))) continue;
      }
      const last = idx.at(-1), from = ps.slice(i, last + 1).join("");
      if (like === "close" || (!strict && from !== term)) {
        replaced.push({ from, to: term });
        ps.splice(i, last - i + 1, term);
      } else {
        i = last; // spelled right already: its words are taken
      }
      break;
    }
  }
  return { text: ps.join(""), replaced };
}

// Parakeet's tokenizer keeps its languages' most frequent words whole ("▁stop", "▁andere"): the common words a single
// capitalised word must not be to be corrected (a sentence's first word, a German noun). tokens: tokens.txt's text.
export function commonWordsOf(tokens) {
  return new Set(tokens.split("\n").map((l) => l.split(" ")[0]).filter((t) => /^▁\p{L}{2,}$/u.test(t)).map((t) => t.slice(1).toLowerCase()));
}

// ── the guard for a transcript in another script ───────────────────────────────────────────────────────────────────

// The scripts Parakeet writes besides Latin: Cyrillic (Bulgarian, Russian, Ukrainian) and Greek. Kepler's languages
// (core/identity.js) are all written in Latin, so either is the model guessing the language wrong — in the lab a lone
// "Stopp" came back as "Стоп".
const FOREIGN_SCRIPT = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;
export const inForeignScript = (text) => FOREIGN_SCRIPT.test(text);

const CYRILLIC = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m",
  н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch",
  ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya", і: "i", ї: "yi", є: "ye", ґ: "g",
};
// German spells the same sounds its own way (w, sch, tsch, j): its phonetic code then compares like with like.
const CYRILLIC_DE = { в: "w", ж: "sch", з: "s", й: "j", х: "ch", ц: "z", ч: "tsch", ш: "sch", щ: "schtsch", ё: "jo", ю: "ju", я: "ja", ї: "ji", є: "je" };
const GREEK = {
  α: "a", β: "b", γ: "g", δ: "d", ε: "e", ζ: "z", η: "i", θ: "th", ι: "i", κ: "k", λ: "l", μ: "m", ν: "n", ξ: "x",
  ο: "o", π: "p", ρ: "r", σ: "s", ς: "s", τ: "t", υ: "y", φ: "f", χ: "ch", ψ: "ps", ω: "o",
  ά: "a", έ: "e", ή: "i", ί: "i", ό: "o", ύ: "y", ώ: "o",
};
const TRANSLITERATION = { en: { ...CYRILLIC, ...GREEK }, de: { ...CYRILLIC, ...CYRILLIC_DE, ...GREEK } };

// Letter by letter into the language's spelling, each letter's case kept on the first character it becomes.
export function transliterate(text, language = "en") {
  const table = TRANSLITERATION[language] ?? TRANSLITERATION.en;
  return [...text].map((ch) => {
    const lower = ch.toLowerCase(), t = table[lower];
    if (t === undefined) return ch;
    return ch !== lower && t ? t[0].toUpperCase() + t.slice(1) : t;
  }).join("");
}

/**
 * The guard's reading of a transcript in another script: transliterated, its words mapped to the language's command
 * words (close or spelled alike, common words included), then corrected to the vocabulary as correct() does. resolved:
 * every word of the result is a command or vocabulary word — anything else is not a short command it can stand for.
 * @returns {{ text: string, latin: string, resolved: boolean, replaced: { from: string, to: string }[] }}
 */
export function guardForeignScript(text, terms, { language = "en", commonWords = new Set() } = {}) {
  const latin = transliterate(text, language);
  const commands = commandWords(language);
  const asCommand = correct(latin, commands, { language, strict: false });
  const asTerm = correct(asCommand.text, terms, { language, commonWords });
  const known = new Set([...commands, ...terms].flatMap(wordsOf).map(letters));
  const words = asTerm.text.match(/[\p{L}\p{N}']+/gu) ?? [];
  return {
    text: asTerm.text, latin,
    resolved: words.length > 0 && words.every((w) => known.has(letters(w))),
    replaced: [...asCommand.replaced, ...asTerm.replaced],
  };
}

// ── joining live dictation's segments ──────────────────────────────────────────────────────────────────────────────

// Words that rarely open a sentence but often follow a pause inside one (conjunctions, articles, prepositions, personal
// pronouns), per language. Not "I" (always capitalised) nor German "Sie"/"Ihr" (the polite you is capitalised).
export const FUNCTION_WORDS = {
  en: ["and", "or", "but", "because", "that", "which", "who", "than", "as", "if", "when", "whether", "though", "although",
    "since", "until", "unless", "the", "a", "an", "to", "of", "in", "on", "at", "for", "with", "from", "by", "about",
    "into", "we", "you", "he", "she", "it", "they", "not"],
  de: ["und", "oder", "aber", "denn", "sondern", "weil", "dass", "ob", "wenn", "als", "wie", "damit", "obwohl", "während",
    "bis", "der", "die", "das", "den", "dem", "des", "ein", "eine", "einen", "einem", "einer", "eines", "ich", "wir", "du",
    "er", "es", "man", "mich", "mir", "uns", "sich", "nicht", "zu", "zum", "zur", "in", "im", "an", "am", "auf", "aus",
    "für", "von", "vom", "bei", "nach", "über", "unter", "vor", "um", "durch", "gegen", "ohne", "mit"],
};

/**
 * The live text with the next segment joined on. Parakeet writes each segment as a sentence — capitalised, often with a
 * period — though the pause that cut it may lie inside one ("… sollten. Den Commit …"). Only when the text ends with a
 * single period and the segment opens with one of the language's function words is the period dropped and that word
 * lower-cased; nothing else is lower-cased (German nouns are capitalised). A language without a list joins as it is.
 */
export function joinSegment(text, segment, language = "en") {
  const next = String(segment ?? "").trim();
  if (!next) return text;
  if (!text) return next;
  const first = /^\p{L}+/u.exec(next)?.[0];
  const words = FUNCTION_WORDS[language];
  if (first && words?.includes(first.toLowerCase()) && /[^.]\.$/u.test(text)) {
    return `${text.slice(0, -1)} ${first.toLowerCase()}${next.slice(first.length)}`;
  }
  return `${text} ${next}`;
}
