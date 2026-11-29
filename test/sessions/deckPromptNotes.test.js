// A hosted session's first task carries Kepler's notes as a leading <kepler_notes> block (assistant/sessionPrimer.js): the
// deck's card shows the owner's task, not the notes. In-memory database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deckState, ingest } from "../../assistant/deck.js";

test("a turn's prompt on the deck leaves out Kepler's notes before it", () => {
  const notes = "<kepler_notes>\nKepler's notes that may bear on this (as of 2026-11-17, verify before relying on them):\n- A fact (chat, 2026-11-01)\n</kepler_notes>";
  ingest({ hook_event_name: "UserPromptSubmit", session_id: "notes-s", cwd: "C:/code/Kepler", prompt: `${notes}\n\nWhy does the Teams poll time out` });
  assert.equal(deckState().find((s) => s.id === "notes-s").prompt, "Why does the Teams poll time out");
  ingest({ hook_event_name: "UserPromptSubmit", session_id: "plain-s", cwd: "C:/code/Kepler", prompt: "A task <kepler_notes>quoted</kepler_notes> later" });
  assert.equal(deckState().find((s) => s.id === "plain-s").prompt, "A task <kepler_notes>quoted</kepler_notes> later", "only a leading block is notes");
});
