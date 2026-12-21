// What offline speech recognition's transcript goes through (assistant/sttCorrect.js): the vocabulary read from the
// spelling hint, the phonetic codes, the conservative correction of near misses, and the guard for a transcript in
// another script. Generic names only: the fictional owner's, the assistant's, made-up products.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  vocabularyTerms, koelner, soundex, correct, commonWordsOf, inForeignScript, transliterate, guardForeignScript, commandWords,
} from "../../assistant/sttCorrect.js";

const TERMS = vocabularyTerms("Alex Morgan talks to Kepler about Claude Code, VS Code, Grafana, Terraform and Spotify-Playlists.", ["Pull Request"]);

test("the vocabulary: capitalised runs of each part, a one-word part whatever its case, the extra words as they are", () => {
  assert.deepEqual(TERMS, ["Alex Morgan", "Kepler", "Claude Code", "VS Code", "Grafana", "Terraform", "Spotify-Playlists", "Pull Request"]);
  assert.deepEqual(vocabularyTerms("Kepler, Alex Morgan, Claude Code, VS Code, Git, my-repo."), ["Kepler", "Alex Morgan", "Claude Code", "VS Code", "Git", "my-repo"]);
  assert.deepEqual(vocabularyTerms("", ["  Bosco  ", ""]), ["Bosco"], "trimmed, nothing empty");
  assert.deepEqual(vocabularyTerms("Node.js and Deno."), ["Node.js", "Deno"], "a dot inside a name is no sentence end");
});

test("the phonetic codes: Kölner Phonetik and Soundex as published", () => {
  assert.equal(koelner("Müller-Lüdenscheidt"), "65752682");
  assert.equal(koelner("Wikipedia"), "3412");
  assert.equal(koelner("Claude"), koelner("Cloud"));
  for (const [w, code] of [["Robert", "R163"], ["Rupert", "R163"], ["Tymczak", "T522"], ["Pfister", "P236"], ["Ashcraft", "A261"], ["Lee", "L000"]]) {
    assert.equal(soundex(w), code, w);
  }
});

test("a near miss of a term is corrected, in German by Kölner Phonetik", () => {
  const r = correct("Ich habe Cloud Code und Keppler offen.", TERMS, { language: "de" });
  assert.equal(r.text, "Ich habe Claude Code und Kepler offen.");
  assert.deepEqual(r.replaced, [{ from: "Cloud Code", to: "Claude Code" }, { from: "Keppler", to: "Kepler" }]);
});

test("in English by Soundex, in another language by spelling alone", () => {
  assert.equal(correct("Open Keppler please", TERMS, { language: "en" }).text, "Open Kepler please");
  assert.equal(correct("Abre Keppler", TERMS, { language: "es" }).text, "Abre Kepler");
});

test("conservative: lower-case, common, far or short words stay; a pair needs one word right", () => {
  assert.equal(correct("ich habe keppler gesagt", TERMS, { language: "de" }).text, "ich habe keppler gesagt", "lower case: no name");
  assert.equal(correct("Keppler", TERMS, { language: "de", commonWords: new Set(["keppler"]) }).text, "Keppler", "a common word");
  assert.equal(correct("Tepler", TERMS, { language: "de" }).text, "Tepler", "one edit, but it sounds different");
  assert.equal(correct("Cloud Coat", TERMS, { language: "de" }).text, "Cloud Coat", "neither word of the pair is right");
  assert.equal(correct("Kepplerei", TERMS, { language: "de" }).text, "Kepplerei", "more than one edit per four letters");
  assert.equal(correct("Gut", ["Git"], { language: "de" }).text, "Gut", "a term under four letters is never close");
  assert.equal(correct("Claude Code", TERMS, { language: "de" }).replaced.length, 0, "spelled right already");
});

test("the model's common words come from its tokenizer's whole-word tokens", () => {
  const words = commonWordsOf("<blk> 0\n▁the 1\n▁Stop 2\n▁a 3\nab 4\n▁über 5\n");
  assert.deepEqual([...words].sort(), ["stop", "the", "über"]);
});

test("the guard: Cyrillic or Greek is foreign, transliterated in the language's spelling", () => {
  assert.equal(inForeignScript("Стоп"), true);
  assert.equal(inForeignScript("Στοπ"), true);
  assert.equal(inForeignScript("Café, Zürich, José"), false, "accents are Latin");
  assert.equal(transliterate("Жарвис", "en"), "Zharvis");
  assert.equal(transliterate("Жарвис", "de"), "Scharwis");
  assert.equal(transliterate("Στοπ!", "en"), "Stop!");
});

test("the guard reads a lone command word, in the owner's language", () => {
  assert.deepEqual(guardForeignScript("Стоп", TERMS, { language: "de" }), { text: "Stopp", latin: "Stop", resolved: true, replaced: [{ from: "Stop", to: "Stopp" }] });
  const en = guardForeignScript("стоп.", TERMS, { language: "en" });
  assert.equal(en.text, "Stop.", "spelled alike: the command's spelling");
  assert.equal(en.resolved, true);
  assert.ok(commandWords("en").includes("Stop") && commandWords("de").includes("Weiter"));
  assert.deepEqual(commandWords("fr"), commandWords("en"), "a language without its own words: English's");
});

test("the guard reads a vocabulary word, and nothing else", () => {
  const name = guardForeignScript("Кеплер", TERMS, { language: "de" });
  assert.deepEqual([name.text, name.resolved], ["Kepler", true]);
  const sentence = guardForeignScript("Привет как дела", TERMS, { language: "de" });
  assert.deepEqual([sentence.text, sentence.resolved], ["Priwet kak dela", false]);
  const mixed = guardForeignScript("Стоп музыка", TERMS, { language: "de" });
  assert.equal(mixed.resolved, false, "one word more than a command: not a short command");
});
