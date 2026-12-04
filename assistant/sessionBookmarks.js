// assistant/sessionBookmarks.js — what the owner pinned in a session's chat (bookmarks, to find a reply of
// an hour-long session again): one of their prompts or one of Claude's replies, by its item id, kept per Claude Code
// session id — so they survive a restart of Kepler and a resume, which reads the transcript back under the same item ids
// (assistant/sessionHost.js). Each pin keeps the words it starts with and the item's time, for the tab's list: a pin whose
// item is no longer in the chat (a resume after a compaction reads only what follows it) still shows there.
// In data/session-bookmarks.json, written whole through a temp file (as data/orbit-host.json); none under node --test.
import fs from "node:fs";
import path from "node:path";

const FILE = process.env.NODE_TEST_CONTEXT ? null : path.resolve("data", "session-bookmarks.json");
const LINE = 160;

// The first line with words in it, without the marks markdown puts before it (a heading, a list, a quote).
export function firstLine(text) {
  const line = String(text ?? "").split("\n").map((l) => l.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)+/, "").trim()).find(Boolean) ?? "";
  return line.length > LINE ? `${line.slice(0, LINE - 1)}…` : line;
}

// The temp file over the kept one. On Windows a virus scanner or the indexer may hold a fresh file for a moment (EPERM,
// EBUSY — seen twice in two days): the rename is tried again for up to a second before it counts as failed.
function renameOver(from, to) {
  for (let i = 0; ; i++) {
    try { return fs.renameSync(from, to); } catch (e) {
      if (i >= 20 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

// file: where they are kept (null: only in memory).
export function createBookmarks({ file = FILE } = {}) {
  let all = {}; // session id → [{ id, kind, text, at, pinnedAt }], in the order he pinned them
  if (file && fs.existsSync(file)) all = JSON.parse(fs.readFileSync(file, "utf8"));
  function keep() {
    if (!file) return;
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(all, null, 1));
    renameOver(`${file}.tmp`, file);
  }
  return {
    of: (sessionId) => all[sessionId] ?? [],
    // item: the item as the host has it (a prompt or a reply, whole; at null: a Copilot session's history). Pinned
    // twice, it stays as it was.
    pin(sessionId, item) {
      const pins = all[sessionId] ?? [];
      if (pins.some((p) => p.id === item.id)) return;
      all[sessionId] = [...pins, { id: item.id, kind: item.kind, text: firstLine(item.text), at: item.at, pinnedAt: new Date().toISOString() }];
      keep();
    },
    unpin(sessionId, id) {
      const pins = (all[sessionId] ?? []).filter((p) => p.id !== id);
      if (pins.length === (all[sessionId] ?? []).length) return;
      if (pins.length) all[sessionId] = pins; else delete all[sessionId];
      keep();
    },
  };
}
