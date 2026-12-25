// What the sessions' list says under a title (assistant/sessionHost.js): how the last reply begins, on one plain line,
// read from a transcript's end for a session no process runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { saidLine, lastReplyIn } from "../../assistant/sessionHost.js";

test("the first paragraph with words, without its markdown", () => {
  assert.equal(saidLine("## Done\n\nThe rest."), "Done");
  assert.equal(saidLine("---\n\n**It runs** in `app.js`, see [the docs](https://x.example/a).\nAll green.\n\nMore."), "It runs in app.js, see the docs. All green.");
  assert.equal(saidLine("```js\nlet a = 1;\n```\n\n- first\n- second"), "first second");
  assert.equal(saidLine("x".repeat(400)).length, 160);
  for (const none of ["", null, "```\nonly code\n```", "No response requested."]) assert.equal(saidLine(none), null);
});

test("the last reply with words of the session itself, over tool calls, sub-agents and lines broken by a piece", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kepler-said-")), "t.jsonl");
  const say = (text, more = {}) => ({ type: "assistant", message: { content: [{ type: "text", text }] }, ...more });
  fs.writeFileSync(file, [
    say("The old one."), say("The table is right again.\n\nDetails."), { type: "user", message: { content: 'it said "type":"assistant"' } },
    { type: "assistant", message: { content: [{ type: "tool_use", id: "1", name: "Bash", input: {} }] } }, say("From a helper", { isSidechain: true }), say("No response requested."),
  ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  assert.equal(await lastReplyIn(file, 64), "The table is right again.");
  assert.equal(await lastReplyIn(file), "The table is right again.");
});
