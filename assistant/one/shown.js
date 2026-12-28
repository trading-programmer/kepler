// An answer as Kepler One shows it: its markdown as HTML, to be read from a sofa. Nothing can be clicked there: a link is its
// words, a bare address its site. The chat keeps all of it.
import { inline, markdown } from "../../setup/markdown.js";
import { splitSpoken } from "../spokenPart.js";

const RULE = /^\s*(?:-{3,}|\*{3,})\s*$/, ROW = /^\s*\|.*\|\s*$/, LINE = /^[\s|:-]+$/;
const cells = (row) => row.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => inline(c.trim().replace(/\\\|/g, "|")));
const tr = (row, tag) => `<tr>${cells(row).map((c) => `<${tag}>${c}</${tag}>`).join("")}</tr>`;
function table(rows) {
  const head = rows.length > 1 && LINE.test(rows[1]), body = rows.slice(head ? 2 : 0);
  return `<table>${head ? tr(rows[0], "th") : ""}${body.map((r) => tr(r, "td")).join("")}</table>`;
}
const siteOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };

// → { html, written: whether there is more in it than what is spoken }
// full: nothing left out, an address and where a link leads stand there whole (a plan to be approved).
export function shown(text, { full = false } = {}) {
  const out = [];
  let part = [], rows = [], code = false;
  const flush = () => { if (part.length) out.push(markdown(part.join("\n"))); if (rows.length) out.push(table(rows)); part = []; rows = []; };
  for (const line of String(text ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*```/.test(line)) code = !code;
    if (!code && ROW.test(line)) { if (part.length) flush(); rows.push(line); continue; }
    if (rows.length) flush();
    if (!code && RULE.test(line)) { flush(); out.push("<hr>"); } else part.push(code ? line : full ? line.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, "$1 ($2)") : line.replace(/(?<![(\w/"'])https?:\/\/[^\s<>)"']+/g, siteOf));
  }
  flush();
  return { html: out.join("\n").replace(/<a [^>]*>([^]*?)<\/a>/g, "$1").replace(/^(?:<hr>\s*)+|(?:\s*<hr>)+$/g, ""), written: splitSpoken(String(text ?? "")).written };
}

// "Jarvis, back" comes in as "Job back" now and then: what is left of a name nobody asked about. A short order without its first word,
// null where that word may mean something. Only for what is done at once and undone as easily.
const MEANS = /^(?:nicht|nein|nie|kein\p{L}*|ja|und|oder|wie|was|wo|wer|wann|warum|welche\p{L}*|ist|hat|geht|kommt?|wieso|weshalb|wenn|falls|ob|alles?|eins|schritt|mach|rebase|version|text|neue[ns]?|new|roll\p{L}*|dreh\p{L}*|spul\p{L}*|setz\p{L}*|stell\p{L}*|fahr\p{L}*|lösch\p{L}*|beend\p{L}*|stopp?\p{L}*|schließ\p{L}*|erstell\p{L}*|bau\p{L}*|test\p{L}*|prüf\p{L}*|fix\p{L}*|änder\p{L}*|änderung|wechs\p{L}*|push\p{L}*|pull|commit\p{L}*|merge\p{L}*|branch|revert|switch|docker|server|git|npm|delete|remove|create|build|check|if|when|why|all|everything|gib|nimm|no|not|don't|never|yes|and|or|what|how|where|who|is|has|turn|put|give|take|make|come)$/iu;
export function afterCall(text) {
  const w = String(text ?? "").trim().split(/\s+/), first = w[0].replace(/[^\p{L}']/gu, "");
  return w.length < 2 || w.length > 4 || !first || MEANS.test(first) ? null : w.slice(1).join(" ");
}

// ── reading on by voice ── "weiter runter", "scroll up a bit": done at once, no model is asked. Every word has to be one of these.
const set = (s) => new Set(s.split(" "));
const WAYS = {
  en: { fill: set("scroll go move read can could you please thanks a bit little further more on to the and now again back way all page"), down: set("down downwards"), up: set("up upwards"), top: set("top beginning start"), end: set("bottom end"), on: /\b(?:read on|read further|scroll on|further on)\b/ },
  de: { fill: set("scroll scrolle scrollen geh gehe mach kannst könntest du lies bitte danke mal noch noch'n weiter ein etwas bisschen stück nach und jetzt wieder nochmal zum an den ans das ganz seite"), down: set("runter hinunter herunter unten runterscrollen weiterlesen"), up: set("hoch rauf hinauf oben hochscrollen"), top: set("anfang"), end: set("ende"), on: /\b(?:lies|noch|scrolle?) (?:bitte |mal |noch )*weiter\b/ },
};
// name: the assistant's, said before it. → "up", "down", "top", "end", or null where it is anything else.
export function wayOf(text, language = "en", name = "") {
  const say = String(text ?? "").toLowerCase(), called = name.toLowerCase().match(/[\p{L}']+/gu) ?? [];
  const w = (say.match(/[\p{L}']+/gu) ?? []).filter((x) => !called.includes(x)), { fill, down, up, top, end, on } = WAYS[language] ?? WAYS.en;
  if (!w.length || w.length > 9 || !w.every((x) => [fill, down, up, top, end].some((s) => s.has(x)))) return null;
  const has = (s) => w.some((x) => s.has(x));
  if (w.includes("mach") && !(w.includes("weiter") && (has(down) || has(up)))) return null; // "mach noch weiter" is an order to a session
  const all = w.includes("ganz") || (w.includes("all") && w.includes("way"));
  const ways = [has(down) && (all ? "end" : "down"), has(up) && (all ? "top" : "up"), has(top) && w.length > 1 && "top", has(end) && w.length > 1 && "end"].filter(Boolean);
  if (ways.length) return new Set(ways).size === 1 ? ways[0] : ways.includes("top") && !has(down) && !has(end) ? "top" : ways.includes("end") && !has(up) && !has(top) ? "end" : null; // "up to the beginning"
  return on.test(w.join(" ")) ? "down" : null;
}
