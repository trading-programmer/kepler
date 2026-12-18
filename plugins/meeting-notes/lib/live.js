// "Assistant live" in words: the spoken command in an owner's line, the live lines as a model reads them, the
// instructions of both stages of a remark and of a command, and their answers read back — each answer checked, a bad
// one an error with its reason, never a guess.
import { clock } from "./notes.js";

export const KINDS = ["fact", "knowledge", "open", "idea"];
// The chat tools that message or mail a person: a command's turn runs without them and gives back a draft instead.
export const MESSAGE_TOOLS = ["sendTeamsMessage", "sendMail"];

// The chat agent's options for a live turn in the meeting's own owner thread: a check reads only (nothing outward), a
// command has the owner's tools but none that messages a person, a send is the owner's tap on a draft.
export function agentOptions(mode, { meetingId, ownerName }) {
  const base = { chatId: `dashboard:meeting:${meetingId}`, senderName: ownerName, interactive: true };
  if (mode === "check") return { ...base, readOnly: true };
  if (mode === "command") return { ...base, withoutTools: [...MESSAGE_TOOLS] };
  if (mode === "send") return base;
  throw new Error(`no live turn of the kind "${mode}"`);
}
const RECENT_MS = 5 * 60_000;
const RECENT_CHARS = 8000;

// Levenshtein, for a misheard name ("Javis", "Jarwis").
export function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

const wordsOf = (text) => [...text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)].map((m) => ({ w: m[0], i: m.index, end: m.index + m[0].length }));
// One letter off passes for a word of four or more; a short one must be heard as it is ("Max" is no "may").
const sameWord = (heard, part) => { const a = heard.toLowerCase(), b = part.toLowerCase(); return a === b || (b.length >= 4 && editDistance(a, b) <= 1); };

// A live line that addresses the assistant by name → { text: from the name on, ask: the command without the name,
// pending? } or null. Only the owner's microphone counts: the call's sound (the loopback) never commands anything.
// Addressed: the name begins a sentence ("Nova, check that"), follows a comma ("Okay, Nova, …"), or follows one
// word and is set off ("Okay Nova, …"); a mention inside a sentence ("I asked Nova") is none. The name alone
// ("Nova?") is pending: the piece was cut at the pause after it, the owner's next line carries the command.
export function detectCommand({ track, text }, name) {
  if (track !== "mic") return null;
  const parts = String(name ?? "").split(/\s+/).filter(Boolean);
  if (!parts.length) throw new Error("no assistant name to listen for");
  const t = String(text ?? ""), ws = wordsOf(t);
  for (let k = 0; k + parts.length <= ws.length; k++) {
    if (!parts.every((p, x) => sameWord(ws[k + x].w, p))) continue;
    const start = ws[k].i, end = ws[k + parts.length - 1].end;
    const sentence = t.slice(0, start).replace(/^[\s\S]*[.!?…]/, "");
    const after = t.slice(end);
    const opens = !sentence.trim() || /,\s*$/.test(sentence) || (wordsOf(sentence).length === 1 && /^\s*[,!?:]/.test(after));
    if (!opens) continue;
    const ask = after.replace(/^[\s,!?:;.…-]+/, "").trim();
    if (ask) return { text: t.slice(start).trim(), ask };
    if (!sentence.trim()) return { text: t.slice(start).trim(), ask: "", pending: true };
    return null;
  }
  return null;
}

// The live lines of the last minutes, as many as fit the prompt's room.
export function recentLines(lines, { ms = RECENT_MS, chars = RECENT_CHARS } = {}) {
  const last = lines.at(-1);
  if (!last) return [];
  const out = lines.filter((l) => l.at >= last.at - ms);
  let size = out.reduce((a, l) => a + l.text.length + 30, 0);
  while (out.length > 1 && size > chars) size -= out.shift().text.length + 30;
  return out;
}

// The live lines as a model reads them: numbered, the owner by name, the clock from the meeting's start.
export const linesText = (lines, owner) => lines.map((l) => `L${l.n} [${clock(l.at)}] ${l.who === "You" ? owner : "Others"}: ${l.text}`).join("\n");

const cardText = (c) => c.kind === "task"
  ? `- [command] ${c.title}${c.result ? ` → ${c.result}` : ""}`
  : `- ${c.title}${c.points.length ? `: ${c.points.map((p) => `(${p.kind}) ${p.text}`).join(" ")}` : ""}`;

// ── stage 1: one fast call per new piece, no tools ──

export function remarkSystem({ owner, assistant, language }) {
  return `You are ${assistant}, ${owner}'s assistant, following a meeting live from its transcript. The transcript comes
from a local speech recognizer in pieces of 8 to 20 seconds: "${owner}" is what ${owner}'s microphone heard, "Others" is
everyone else in the call (one track, not told apart). Names and terms may be misheard.

You show ${owner} short written cards while the meeting runs — never spoken — and only when a card adds something
${owner} would want to know right now:
- fact: a statement in the meeting that is wrong or lacks context (a number, a rule, a date, a name) — the correction or the context
- knowledge: something from ${owner}'s own knowledge that matters here (Jira, earlier meetings, notes, what ${owner} knows) — you cannot look it up yourself, say what to look up in "checkWhat"
- open: an open point, a risk, who promised what, a question ${owner} should ask now
- idea: a suggestion of your own
Stay quiet otherwise: no summary of what was just said, nothing about small talk, nothing you already showed or that
${owner} already asked you to do (both are listed), nothing about lines that are not new. Most pieces need no card.
Several things at once go into ONE card with several points.

Answer with one JSON object and nothing else:
{"card": null}
or
{"card": {"title": "one short line: the point itself", "points": [{"kind": "fact|knowledge|open|idea", "text": "one or two sentences"}], "lines": [the L numbers of the lines it is about], "check": true, "checkWhat": "what to verify or look up, or null"}}
"check" is true when a point states a fact that must be verified before ${owner} reads it, or needs ${owner}'s
knowledge; a fact or knowledge point is always checked. Write the title and the points in ${language}.`;
}

export function remarkQuestion({ title, attendees = [], owner, lines, newFrom, cards = [] }) {
  return `Meeting: ${title || "(no title)"}
${attendees.length ? `Invited: ${attendees.join(", ")}\n` : ""}
Cards you showed and ${owner}'s commands so far:
${cards.length ? cards.map(cardText).join("\n") : "(none yet)"}

The transcript of the last minutes (lines from L${newFrom} on are new):
${linesText(lines, owner)}`;
}

// Text between the first { and the last } as JSON: the answer's one object.
function jsonOf(text, who) {
  const raw = String(text ?? "");
  const start = raw.indexOf("{"), end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error(`${who} answered no JSON${raw.trim() ? `: "${raw.trim().slice(0, 200)}"` : ""}`);
  try { return JSON.parse(raw.slice(start, end + 1)); } catch (e) { throw new Error(`${who} answered broken JSON (${e.message})`); }
}

function pointsOf(v, who) {
  if (!Array.isArray(v) || !v.length) throw new Error(`${who} gave a card without points`);
  return v.map((p) => {
    if (!KINDS.includes(p?.kind)) throw new Error(`${who} gave a point of no known kind (${JSON.stringify(p?.kind)})`);
    if (typeof p.text !== "string" || !p.text.trim()) throw new Error(`${who} gave an empty point`);
    return { kind: p.kind, text: p.text.trim() };
  });
}
const titleOf = (v, who) => { if (typeof v !== "string" || !v.trim()) throw new Error(`${who} gave a card without a title`); return v.trim(); };

// Stage 1's answer → { card: null } or { card: { title, points, lines, check, checkWhat } }.
export function parseRemark(text) {
  const who = "the live analysis";
  const j = jsonOf(text, who);
  if (!("card" in j)) throw new Error(`${who} answered without "card"`);
  if (j.card === null) return { card: null };
  const c = j.card;
  const points = pointsOf(c?.points, who);
  return {
    card: {
      title: titleOf(c.title, who), points,
      lines: Array.isArray(c.lines) ? c.lines.filter(Number.isInteger) : [],
      check: c.check === true || points.some((p) => p.kind === "fact" || p.kind === "knowledge"),
      checkWhat: typeof c.checkWhat === "string" && c.checkWhat.trim() ? c.checkWhat.trim() : null,
    },
  };
}

// ── stage 2: a read-only turn of the chat agent, only for a card that needs checking ──

export function checkPrompt({ title, owner, language, draft, lines }) {
  return `[Meeting "${title || "(no title)"}", live: ${owner} is in it now and reads your cards. This is a check of your own, not a request from ${owner}: nothing goes out, nothing is created.]
Your quick look at the transcript drafted this card for ${owner}:
${JSON.stringify({ title: draft.title, points: draft.points })}
${draft.checkWhat ? `What to verify or look up: ${draft.checkWhat}\n` : ""}
The transcript of the last minutes ("${owner}" is ${owner}, "Others" the rest of the call):
${linesText(lines, owner)}

Check the card with your tools: memory, earlier meeting notes, Jira, the web where it is about the world. Correct it,
complete it, or drop it when it turns out wrong or adds nothing ${owner} needs now.
Answer with one JSON object and nothing else:
{"keep": true, "title": "…", "points": [{"kind": "fact|knowledge|open|idea", "text": "…"}], "source": "where it comes from, short: a ticket key, a meeting and its date, a document, a web page"}
or {"keep": false, "why": "…"}
Write the title and the points in ${language}.`;
}

// Stage 2's answer → { keep: false, why } or { keep: true, title, points, source }.
export function parseChecked(text) {
  const who = "the check";
  const j = jsonOf(text, who);
  if (typeof j.keep !== "boolean") throw new Error(`${who} answered without "keep"`);
  if (!j.keep) return { keep: false, why: typeof j.why === "string" ? j.why.trim() : "" };
  if (typeof j.source !== "string" || !j.source.trim()) throw new Error(`${who} gave no source`);
  return { keep: true, title: titleOf(j.title, who), points: pointsOf(j.points, who), source: j.source.trim() };
}

// ── commands: an owner turn with all tools but the ones that message a person ──

export function commandPrompt({ title, owner, language, command, spokenAt = null, lines }) {
  return `[Meeting "${title || "(no title)"}", live. ${owner} gave you a command during the meeting — ${spokenAt != null ? `said aloud at ${clock(spokenAt)}` : "typed"} — and reads your answer on a card; nothing is spoken.]
${owner}'s command: "${command}"
"This", "that", "das" and the like mean what was discussed just before. The transcript of the last minutes ("${owner}" is ${owner}, "Others" the rest of the call):
${lines.length ? linesText(lines, owner) : "(nothing transcribed yet)"}

Do it now with your tools. One rule above all: send no message and no mail to anyone — no Teams message, no mail, no
other channel. Where the command means to message or mail a person, write the message as a draft and give it back:
${owner} sends it with one tap.
Answer with one JSON object and nothing else:
{"result": "what you did or found, one to three sentences in ${language}", "link": "the address of what you created or found, or null", "draft": null}
or, with a message to send:
{"result": "…", "link": null, "draft": {"to": "who it goes to", "channel": "teams or mail", "subject": "for a mail, else null", "text": "the message, in the language it should go out in"}}
If you could not do it, say why in "result" and add "failed": true.`;
}

const textOr = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

// A command's answer → { failed, result, link, draft: null | { to, channel, subject, text } }.
export function parseCommandResult(text) {
  const who = "the command's turn";
  const j = jsonOf(text, who);
  const result = textOr(j.result);
  if (!result) throw new Error(`${who} answered without a result`);
  let draft = null;
  if (j.draft != null) {
    const d = j.draft;
    if (!textOr(d.to) || !textOr(d.channel) || !textOr(d.text)) throw new Error(`${who} gave a draft without its recipient, channel or text`);
    draft = { to: d.to.trim(), channel: d.channel.trim(), subject: textOr(d.subject), text: d.text.trim() };
  }
  const link = textOr(j.link);
  return { failed: j.failed === true, result, link: link && /^https?:\/\//.test(link) ? link : null, draft };
}

// The owner tapped Send: a second owner turn with exactly the draft.
export function sendPrompt({ title, owner, language, draft }) {
  return `[Meeting "${title || "(no title)"}". ${owner} tapped Send on a message you drafted during the meeting: send it now, exactly as written.]
To: ${draft.to}
Channel: ${draft.channel}
${draft.subject ? `Subject: ${draft.subject}\n` : ""}Message:
"""
${draft.text}
"""
Send this exact message with your tools (Teams: the chat with ${draft.to}; mail: ${draft.to}'s address). Change nothing in it.
Answer with one JSON object and nothing else: {"sent": true, "result": "one short line in ${language}: to whom and where"} or {"sent": false, "result": "why not, in ${language}"}`;
}

export function parseSent(text) {
  const who = "the send turn";
  const j = jsonOf(text, who);
  if (typeof j.sent !== "boolean") throw new Error(`${who} answered without "sent"`);
  const result = textOr(j.result);
  if (!result) throw new Error(`${who} answered without a result`);
  return { sent: j.sent, result };
}

