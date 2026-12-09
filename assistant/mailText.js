// assistant/mailText.js — a mail body as the text Kepler stores and reads:
// HTML turned into plain text, the quoted history (everything from the first
// reply header on) cut — only what is new in this mail counts.

const BODY_MAX_CHARS = 12000;
// Corporate mail gateways often prefix external mail with a warning banner — it
// would eat most of the preview while carrying no information.
export const EXTERNAL_BANNER_RE = /^External email:.*?opening attachments\.\s*/i;

// Where the quoted history starts: the reply headers of English and German mail clients.
const QUOTE_START_RE = /^(-{2,}\s*Original Message\s*-{2,}|_{10,}\s*$|From:\s.+\n\s*(Sent|Date):|Von:\s.+\n\s*(Gesendet|Datum):|On .{5,160} wrote:|Am .{5,160} schrieb .{1,100}:)/im;

function decodeEntity(code) {
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
}

// opts: as cleanBodyText's.
export function htmlToText(html, opts) {
  if (!html) return null;
  const t = String(html)
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table|blockquote)>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => decodeEntity(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => decodeEntity(parseInt(h, 16)))
    .replace(/&amp;/gi, "&");
  return cleanBodyText(t, opts);
}

/** Plain text as stored: whitespace tidied, quoted history and banner cut, capped. quoted: the history stays (a mail
 *  the owner hands over, whose point is often the forwarded mail below), max: the cap. */
export const FULL_TEXT_MAX = 40000;

/** A whole mail text as its new part and the quoted history below it (from the first reply header on; null when none). */
export function splitQuoted(text) {
  const t = String(text ?? "").trim();
  const at = t.search(QUOTE_START_RE);
  return at > 0 ? { text: t.slice(0, at).trim(), history: t.slice(at).trim() } : { text: t || null, history: null };
}

export function cleanBodyText(text, { quoted = false, max = BODY_MAX_CHARS } = {}) {
  if (!text) return null;
  let t = String(text).replace(/\r\n?/g, "\n").replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const cut = quoted ? -1 : t.search(QUOTE_START_RE);
  if (cut > 0) t = t.slice(0, cut).trim();
  return t.replace(EXTERNAL_BANNER_RE, "").slice(0, max) || null;
}
