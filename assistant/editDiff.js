// assistant/editDiff.js — an edit of a session's as VS Code's diff editor shows it (the official Claude
// Code extension opens Claude's change in the diff editor, ours showed it only as text in the chat). assistant/ide.js
// sends it to a VS Code window, the extension draws it (vscode-extension/extension.js showEditDiff): each side as text,
// or null for the file itself on disk — live in the editor, with its language and its Problems.
//   An edit Claude asks to make (an Edit, MultiEdit or Write waiting for the owner): the file now ↔ the file as the edit
// would leave it; a new file against empty. Accept and Reject on the diff answer the question (ask: { key, id }).
//   One made before (the chat's Open diff): reconstructed from the tool's input against the file now — its new text
// taken back to the old —, and where the file moved on so far that this is not sure, the snippet alone: the old text ↔
// the new. A Write's old content is in no input: the session keeps what the CLI reported (sessionHost originals).

import fs from "node:fs";
import path from "node:path";

export const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write"]);

// The file as it is now; null when there is none (a file Claude creates).
function readNow(file) {
  try { return fs.readFileSync(file, "utf8"); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
}
const editsOf = (tool, input) => (tool === "MultiEdit" ? input.edits ?? [] : [input]);
// Claude writes "\n"; a Windows checkout has "\r\n". Matched without, written back with what the file had (as Claude
// Code's Edit keeps a file's line endings).
const lf = (t) => String(t ?? "").replace(/\r\n/g, "\n");
const count = (text, part) => text.split(part).length - 1;

// One edit as Claude Code's Edit makes it: the first occurrence (it refuses one that is not unique), every one with
// replace_all; an empty old text writes a file that is new or empty. null: the old text is not there — the edit fails.
function edit(text, from, to, all) {
  if (!from) return text === "" ? to : null;
  const at = text.indexOf(from);
  if (at < 0) return null;
  return all ? text.split(from).join(to) : text.slice(0, at) + to + text.slice(at + from.length);
}
function withEol(text, like) { return like.includes("\r\n") ? text.replace(/\n/g, "\r\n") : text; }

// The text after the edits, one after another (a MultiEdit's each on the last one's result); null: one of them fails.
export function applyEdits(text, edits) {
  let t = lf(text);
  for (const e of edits) {
    t = edit(t, lf(e.old_string), lf(e.new_string), !!e.replace_all);
    if (t === null) return null;
  }
  return withEol(t, text);
}

// The text before the edits, from the text after them: each new text back to its old one, the last edit first. Only
// where that is sure — the new text there, once (replace_all: at all), and not empty (a deletion leaves no mark where
// it was); and the edits made again on it give the text after. null: not sure — the snippet shows instead.
export function revertEdits(text, edits) {
  let t = lf(text);
  for (const e of [...edits].reverse()) {
    const from = lf(e.new_string), to = lf(e.old_string);
    if (!from || (!e.replace_all && count(t, from) !== 1)) return null;
    t = edit(t, from, to, !!e.replace_all);
    if (t === null) return null;
  }
  return applyEdits(t, edits) === lf(text) ? withEol(t, text) : null;
}

// The snippet alone: every old text ↔ every new one, a MultiEdit's one after another.
const snippet = (tool, input, side) => editsOf(tool, input).map((e) => lf(e[side])).join("\n\n");
const titleOf = (file, note) => `${path.basename(file)} ↔ Claude's change${note ? ` (${note})` : ""}`;

// An edit Claude asks to make — the question's id is the diff's (ide.closeDiff(id) once it is answered).
export function askDiff({ id, key, tool, input, cwd }) {
  const file = path.resolve(cwd, input.file_path), now = readNow(file), ask = { key, id };
  if (tool === "Write") return { id, file, title: titleOf(file), left: now === null ? "" : null, right: input.content ?? "", ask };
  const after = applyEdits(now ?? "", editsOf(tool, input));
  if (after === null) return { id, file, title: titleOf(file, "not found in the file — the snippet"), left: snippet(tool, input, "old_string"), right: snippet(tool, input, "new_string"), ask };
  return { id, file, title: titleOf(file), left: now === null ? "" : null, right: after, ask };
}

// A change made before. original: a Write's old content as the CLI reported it ("" for a file it created); undefined
// when the session did not see it (a transcript read back, a file too large for the report).
export function changeDiff({ id, tool, input, cwd, original }) {
  const file = path.resolve(cwd, input.file_path);
  if (tool === "Write") return { id, file, title: titleOf(file, original === undefined ? "written whole — what stood before is not known" : null), left: original ?? "", right: input.content ?? "", ask: null };
  const now = readNow(file), before = now === null ? null : revertEdits(now, editsOf(tool, input));
  if (before === null) return { id, file, title: titleOf(file, "the file moved on — the snippet"), left: snippet(tool, input, "old_string"), right: snippet(tool, input, "new_string"), ask: null };
  return { id, file, title: titleOf(file), left: before, right: null, ask: null };
}
