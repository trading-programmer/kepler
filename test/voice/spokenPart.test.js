// What of an answer is spoken: the words before the first list or heading. In memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { heardPart } from "../../assistant/heardAnswer.js";
import { splitSpoken, spokenSoFar, spokenText, writtenHint } from "../../assistant/spokenPart.js";

getConfig().identity = { ownerName: "Alex Morgan", assistantName: "Kepler", language: "en", timezone: "UTC" };

const recipe = [
  "One moment, let me put something together.",
  "",
  "Classic and simple: **potato hash** (20 min).",
  "",
  "**Ingredients:**",
  "- 500 g potatoes, diced",
  "- 1 onion",
  "",
  "**Method:**",
  "1. Parboil the potatoes (8–10 min)",
  "2. Oil in the pan, fry the onion",
  "",
  "Goes well with a salad.",
].join("\n");

test("a recipe is spoken up to its first list, the rest stays on the screen", () => {
  const cut = splitSpoken(recipe);
  assert.equal(cut.written, true);
  assert.equal(cut.spoken.trim(), "One moment, let me put something together.\n\nClassic and simple: **potato hash** (20 min).");
  assert.equal(spokenText(recipe), `${cut.spoken.trim()} ${writtenHint()}`);
});

test("prose is spoken whole", () => {
  const prose = "At 14:00 you meet Sam.\n\nThe afternoon is free after that.";
  assert.deepEqual(splitSpoken(prose), { spoken: prose, written: false });
  assert.equal(spokenText(prose), prose);
});

test("a plain label before the list is dropped with it", () => {
  const cut = splitSpoken("You'll need:\n- potatoes\n- onions");
  assert.deepEqual(cut, { spoken: "", written: true });
  assert.equal(spokenText("You'll need:\n- potatoes"), writtenHint());
});

test("bullets, numbered steps and headings start the written part; a date does not", () => {
  for (const line of ["* one", "• one", "+ one", "3) three", "12. twelve", "## Plan", "**Method**"]) {
    assert.equal(splitSpoken(`First.\n${line}`).written, true, line);
  }
  for (const line of ["23. September is the date.", "1. October works.", "1. Oktober passt.", "*important* it is.", "2026 was good."]) {
    assert.equal(splitSpoken(`First.\n${line}`).written, false, line);
  }
});

test("a line of dashes ends what is heard, without a hint: the words above it say what stands below", () => {
  const answer = "I would stay with Claude, the numbers are below.\n\n---\n\n| Model | Bench |\n|---|---|\n| Kimi | 68.2 % |\n\nMore about it.";
  assert.deepEqual(splitSpoken(answer), { spoken: "I would stay with Claude, the numbers are below.\n\n", written: true, told: true });
  assert.equal(spokenText(answer), "I would stay with Claude, the numbers are below.");
});

test("a line before the first word parts nothing: the answer is said", () => {
  assert.equal(splitSpoken("---\nIt is done.").written, false);
  assert.equal(heardPart("---\nIt is done.\n\n---\n| a |").text.replace(/-/g, "").trim(), "It is done.");
  assert.deepEqual(heardPart("Done.\n\n---\nrest"), { text: "Done.\n\n", over: true });
});

test("a table and code are not read out either, dashes in a sentence are", () => {
  assert.equal(spokenText("Here you are.\n| Model | Bench |\n|---|---|"), `Here you are. ${writtenHint()}`);
  assert.equal(spokenText("Run this.\n```\nnpm test\n```"), `Run this. ${writtenHint()}`);
  assert.equal(splitSpoken("One --- two.\n`npm` is there.").written, false);
});

test("while it is written, no table's start and no dash is said before it is clear", () => {
  const answer = "The numbers are below.\n\n---\n\n| Model | Bench |\n";
  let said = "";
  for (let i = 1; i <= answer.length; i++) { const cut = spokenSoFar(answer.slice(0, i), false); assert.ok(cut.spoken.startsWith(said.trimEnd()), JSON.stringify(cut.spoken)); said = cut.spoken; if (cut.written) break; }
  assert.equal(said.trim(), "The numbers are below.");
  assert.doesNotMatch(spokenSoFar("Look.\n| Mod", false).spoken, /Mod/);
});

test("the hint is in the owner's language", () => {
  getConfig().identity.language = "de";
  try {
    assert.match(writtenHint(), /Chat/);
    assert.notEqual(writtenHint(), "I've written the rest into the chat.");
  } finally {
    getConfig().identity.language = "en";
  }
});
