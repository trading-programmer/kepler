// What of an answer is spoken: the words before the first list or heading. In memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { splitSpoken, spokenText, writtenHint } from "../../assistant/spokenPart.js";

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

test("the hint is in the owner's language", () => {
  getConfig().identity.language = "de";
  try {
    assert.match(writtenHint(), /Chat/);
    assert.notEqual(writtenHint(), "I've written the rest into the chat.");
  } finally {
    getConfig().identity.language = "en";
  }
});
