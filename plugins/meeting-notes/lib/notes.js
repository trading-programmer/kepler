// From the two transcripts to the notes: one timeline (the microphone is the owner, the system's sound everyone else),
// the writer's instructions, and its answer read back.

const GAP_MS = 2500; // one speaker's segments this close together are one line

// tracks: { mic: segments, system: segments } ([{ from, to, text }], ms); me: the owner's name. → [{ at, who, text }]
export function timeline({ mic = [], system = [] }, { me, others = "Others" }) {
  const all = [...mic.map((s) => ({ ...s, who: me })), ...system.map((s) => ({ ...s, who: others }))].sort((a, b) => a.from - b.from);
  const lines = [];
  for (const s of all) {
    const last = lines.at(-1);
    if (last && last.who === s.who && s.from - last.to <= GAP_MS) { last.text += ` ${s.text}`; last.to = s.to; continue; }
    lines.push({ at: s.from, to: s.to, who: s.who, text: s.text });
  }
  return lines.map(({ at, who, text }) => ({ at, who, text }));
}

export const clock = (ms) => { const s = Math.floor(ms / 1000); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return `${h ? `${h}:` : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(s % 60).padStart(2, "0")}`; };
export const transcriptText = (lines) => lines.map((l) => `[${clock(l.at)}] ${l.who}: ${l.text}`).join("\n");

// The words whisper should spell right: the meeting's title and attendees, the owner, the assistant (its name opens a
// spoken command), the owner's own list. whisper
// takes at most half its text context (224 tokens) as a prompt: a few hundred characters.
export function glossary({ title, attendees = [], owner, assistant, words = [] }, max = 600) {
  const seen = new Set(), out = [];
  for (const w of [owner, assistant, ...attendees, ...words, title]) {
    const t = String(w ?? "").trim();
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    if (out.join(", ").length + t.length + 2 > max) break;
    out.push(t);
  }
  return out.length ? `${out.join(", ")}.` : "";
}

export function systemPrompt({ owner, assistant, language }) {
  return `You are ${assistant}, writing ${owner}'s notes of a meeting from its transcript. The transcript comes from a local
speech recognizer: "${owner}" is what ${owner}'s microphone heard, "Others" is everyone else in the call (one track, not
told apart — attribute to a person only where the words say who it is). Names and terms may be misheard; spell them as
the glossary and the context say where you are sure, never invent a name.

Write for ${owner}, who was there or missed it, in ${language}. Be plain and concrete; say only what the transcript
supports. Where cards are pinned, ${owner} marked them during the meeting as belonging in the notes — ${assistant}'s
remarks and the results of ${owner}'s commands to ${assistant}: take each in where it fits (the summary, a decision, an
action item, an open question); they are not what was said unless the transcript says so.

Answer with one JSON object and nothing else:
{
  "title": "a short title for the meeting — only when none is given, else repeat it",
  "summary": "3 to 6 sentences: what it was about and what came out of it",
  "decisions": ["each decision taken, one sentence, who decided where it is said"],
  "actions": [{ "who": "who does it (\\"${owner}\\" where it is ${owner})", "what": "the task", "due": "when, as said, or null" }],
  "questions": ["what was left open"],
  "facts": ["0 to 6 lasting facts for ${owner}'s knowledge net: what holds after the meeting — a decision, who owns what, an agreed date, how a system works. Each stands alone: name the meeting's title and date, the people and systems, no pronouns. Not the action items, not small talk, nothing that is only true today."]
}
Empty lists where there is nothing. A transcript with no real content (only greetings, a test, silence): a summary that says so and empty lists.`;
}

// The cards the owner pinned while the assistant followed the meeting live ({ kind, title, points, result, source, at }).
export function pinnedText(pins, assistant) {
  return pins.map((p) => p.kind === "task"
    ? `- [${clock(p.at)}] a command to ${assistant}: ${p.title}${p.result ? ` → ${p.result}` : ""}`
    : `- [${clock(p.at)}] ${p.title}${p.points?.length ? `: ${p.points.map((x) => `(${x.kind}) ${x.text}`).join(" ")}` : ""}${p.source ? ` (source: ${p.source})` : ""}`).join("\n");
}

export function question({ title, date, attendees = [], transcript, pinned = [], assistant = "the assistant" }) {
  return `Meeting: ${title || "(no title)"}
Date: ${date}
${attendees.length ? `Invited: ${attendees.join(", ")}\n` : ""}${pinned.length ? `\nPinned cards:\n${pinnedText(pinned, assistant)}\n` : ""}
Transcript:
${transcript}`;
}

const list = (v) => (Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x.trim() : x)).filter(Boolean) : []);

// The writer's answer → { title, summary, decisions, actions, questions, facts }; throws when it is no notes.
export function parseNotes(text) {
  const raw = String(text ?? "");
  const start = raw.indexOf("{"), end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("the notes writer answered no JSON");
  const j = JSON.parse(raw.slice(start, end + 1));
  if (typeof j.summary !== "string" || !j.summary.trim()) throw new Error("the notes writer gave no summary");
  return {
    title: typeof j.title === "string" ? j.title.trim() : "",
    summary: j.summary.trim(),
    decisions: list(j.decisions).filter((d) => typeof d === "string"),
    actions: list(j.actions).filter((a) => a && typeof a.what === "string" && a.what.trim())
      .map((a) => ({ who: typeof a.who === "string" && a.who.trim() ? a.who.trim() : null, what: a.what.trim(), due: typeof a.due === "string" && a.due.trim() ? a.due.trim() : null })),
    questions: list(j.questions).filter((q) => typeof q === "string"),
    facts: list(j.facts).filter((f) => typeof f === "string"),
  };
}

// The notes as markdown: the morning edition's material, the chat tool's answer, a copy for the owner.
export function notesMarkdown(m) {
  const n = m.notes;
  if (!n) return `# ${m.title}\n\n(${m.state})`;
  const sec = (h, xs) => (xs.length ? `\n## ${h}\n${xs.map((x) => `- ${x}`).join("\n")}\n` : "");
  return `# ${m.title}\n${m.startedAt.slice(0, 16).replace("T", " ")} UTC\n\n${n.summary}\n${sec("Decisions", n.decisions)}${sec("Action items", n.actions.map((a) => `${a.who ? `**${a.who}**: ` : ""}${a.what}${a.due ? ` (${a.due})` : ""}`))}${sec("Open questions", n.questions)}${sec("Pinned during the meeting", (m.pins ?? []).map((p) => `${p.title}${p.result ? ` → ${p.result}` : p.points?.length ? `: ${p.points.map((x) => x.text).join(" ")}` : ""}`))}`;
}
