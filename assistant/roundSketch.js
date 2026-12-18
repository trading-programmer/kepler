// A round drawn (the chat's Draw on a turn's Done line, media/session.js): what a session's round did, as one picture —
// its idea, not its file list. Kepler reads the round (its prompt, the session's words in it, the files it changed, its
// commits: sessionHost roundStory), a model draws it as an SVG under the sketch rules (assistant/sketch.js), and the
// picture is kept with the round (session-rounds.json, so it outlives a restart) and shown in the chat at the round.

import path from "node:path";
import { renderSketch, removeDrawing } from "./sketch.js";
import { keepPicture, PICTURES_DIR } from "./chatPictures.js";

const MAX_WORDS = 9000;   // the session's words of the round, its last ones kept: where it ends is what it did
const MAX_FILES = 40;

const SYSTEM = "You draw one picture of what a round of a coding session did, for the developer who asked for it — they take in "
  + "a picture faster than text. Draw the idea, not a file list or a diff: the flow, the parts and how they connect, and when the "
  + "round changed a behaviour, how it works now (before → after side by side only when the contrast is the point). Use the real "
  + "names from the round (functions, services, tables, queues, endpoints, settings). At most about twelve boxes; a one-sentence "
  + "title at the top.\n"
  + "Answer with one SVG document and nothing else: <svg> with a viewBox about 1200 wide, landscape, a white background, labels of "
  + "16 px and more, boxes for the parts, labelled arrows. No scripts, event handlers, links, external images or fonts.";

/** What the model is told of the round. */
export function sketchQuestion(story) {
  let words = story.texts.join("\n\n");
  if (words.length > MAX_WORDS) words = `…${words.slice(-MAX_WORDS)}`;
  const files = story.filesError ? `(not known: ${story.filesError})`
    : story.files.length ? story.files.slice(0, MAX_FILES).map((f) => `- ${f.path} (${f.status}${f.adds != null ? `, +${f.adds} −${f.dels}` : ""})`).join("\n")
      + (story.files.length > MAX_FILES ? `\n… ${story.files.length - MAX_FILES} more` : "")
    : "(none)";
  return [
    story.title ? `Session: ${story.title}` : null,
    `What was asked in round ${story.n}:\n${story.prompt || "(the session went on by itself)"}`,
    `What the session wrote in it:\n${words || "(nothing)"}`,
    `Files it changed:\n${files}`,
    story.commits.length ? `Its commits:\n${story.commits.map((c) => `- ${c}`).join("\n")}` : null,
  ].filter(Boolean).join("\n\n");
}

/** The SVG of the model's answer: the one <svg>…</svg> in it (a model may fence it). */
export function svgOf(text) {
  const m = /<svg\b[\s\S]*<\/svg>/i.exec(String(text ?? ""));
  if (!m) throw new Error("the model answered without a drawing");
  return m[0];
}

/**
 * The round of a chat item drawn → { n, promptId, sketch: { path, caption, at } }. host: the session host (roundAt,
 * roundStory, setRoundSketch); llm({ caller, model, systemInstruction, question }) → { text }.
 */
export async function drawRound({ key, id }, { host, llm, model, render = renderSketch, dir = PICTURES_DIR }) {
  if (typeof id !== "string" || !id) throw Object.assign(new Error("draw a round: { id } of an item of the round"), { status: 400 });
  const { n, promptId } = host.roundAt(key, id);
  const story = await host.roundStory(key, n);
  if (!story.texts.length && !story.files.length && !story.prompt) throw Object.assign(new Error(`round ${n} left nothing to draw from`), { status: 409 });
  const { text } = await llm({ caller: "round-sketch", model: model(), systemInstruction: SYSTEM, question: sketchQuestion(story) });
  const drawn = await render(svgOf(text));
  let kept;
  try { kept = keepPicture(drawn.file, { dir }); } finally { await removeDrawing(drawn.dir); }
  const prompt = story.prompt.replace(/\s+/g, " ").trim();
  const sketch = { path: path.join(dir, kept.name), caption: `Round ${n}${prompt ? `: ${prompt.length > 80 ? `${prompt.slice(0, 79)}…` : prompt}` : ""}`, at: new Date().toISOString() };
  host.setRoundSketch(key, n, sketch);
  return { n, promptId, sketch };
}
