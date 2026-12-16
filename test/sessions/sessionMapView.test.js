// The session map's page (media/sessionMap.js): which area a file of the session belongs to — a folder/ for all under
// it, a glob, a path, or a file's own name —, the way its glow and its review find their boxes.
import { test } from "node:test";
import assert from "node:assert/strict";
import "../../vscode-extension/media/sessionMap.js";

const { matches, sentencesOf, phasesOf, programsIn, linesOf } = globalThis.KeplerSessionMap;

test("an area's patterns: a folder, a glob, a path or a name, case aside", () => {
  assert.equal(matches("src/portal/", "src/portal/start.ts"), true);
  assert.equal(matches("src/portal/", "src/portalx/start.ts"), false);
  assert.equal(matches("src/ui/*.tsx", "src/ui/Chips.tsx"), true);
  assert.equal(matches("src/ui/*.tsx", "src/ui/deep/Chips.tsx"), false, "one * stays in its folder");
  assert.equal(matches("src/**/*.test.ts", "src/a/b/x.test.ts"), true);
  assert.equal(matches("config/scope.json", "config/scope.json"), true);
  assert.equal(matches("scope.json", "config/scope.json"), true, "a name alone matches it anywhere");
  assert.equal(matches("Config/Scope.JSON", "config/scope.json"), true);
  assert.equal(matches("src\\ui\\", "src/ui/Chips.tsx"), true, "backslashes count as slashes");
  assert.equal(matches("a.json", "b.json"), false);
});

test("the flow's sentences: a stop after a number or an abbreviation goes on, a line or a capital after a stop ends one", () => {
  assert.deepEqual(sentencesOf("Die Umstellung lässt sich auf den 25. und 26.11. datieren, z. B. per Log. Jetzt prüfe ich die API."),
    ["Die Umstellung lässt sich auf den 25. und 26.11. datieren, z. B. per Log.", "Jetzt prüfe ich die API."]);
  assert.deepEqual(sentencesOf("## Result\nAll green.\n- first item\n- second item"), ["Result", "All green.", "first item", "second item"]);
  assert.deepEqual(sentencesOf("Stand:\nDie Fakten habe ich."), ["Stand: Die Fakten habe ich."], "a line ending in a colon leads into the next");
});

test("the flow's phases: the question opens one, words after steps close it with their first sentence and open the next", () => {
  const at = (s) => `2026-12-15T10:00:${String(s).padStart(2, "0")}.000Z`;
  const tool = (id, s) => ({ id, kind: "tool", name: "Bash", input: { command: "git status" }, state: "done", at: at(s) });
  const { phases, answer } = phasesOf([
    { id: "u", kind: "user", text: "Is the release on the new database? Please check.", at: at(0) },
    { id: "t1", kind: "text", text: "I look at the configuration first.", at: at(1) },
    tool("a", 2), tool("b", 3),
    { id: "t2", kind: "text", text: "Summary: both point to the new database. Now I check the other region.", at: at(4) },
    tool("c", 5),
    { id: "t3", kind: "text", text: "Yes, it is.", at: at(6) },
    { id: "r", kind: "result", ok: true, at: at(7) },
  ], (it) => it.input.command);
  assert.deepEqual(phases.map((p) => [p.title, p.steps.map((s) => s.id), p.outcome]), [
    ["Is the release on the new database?", ["a", "b"], "both point to the new database."],
    ["Now I check the other region.", ["c"], ""],
  ]);
  assert.equal(phases[0].plan, "I look at the configuration first.");
  assert.equal(answer.id, "t3", "the words after the last step of an ended turn are its answer");
});

test("the programs a command runs: not a heredoc's body, a quoted query or a variable's assignment", () => {
  assert.deepEqual(programsIn("cd \"$X/cache\" && PYTHONUTF8=1 python - <<'PY'\nimport json\nkeys = [1]\ndef move(): pass\nPY\ngit status"), ["python", "git"]);
  assert.deepEqual(programsIn("az appconfig kv list --query \"[?key=='Db__Connection'] | [0]\" -o tsv | head; dotnet test"), ["az", "dotnet"]);
  assert.deepEqual(programsIn("python -c \"\nimport os\np = 1"), ["python"], "a body still streaming in");
  assert.deepEqual(programsIn("Get-Process node | Where-Object { $_.Id } | Stop-Process"), ["Get-Process", "Stop-Process"]);
});

test("the flow's thoughts: one after steps opens a phase, the words after it name that phase and close the one before", () => {
  const at = (s) => `2026-12-15T10:00:${String(s).padStart(2, "0")}.000Z`;
  const tool = (id, s) => ({ id, kind: "tool", name: "Bash", input: { command: "git status" }, state: "done", at: at(s) });
  const { phases } = phasesOf([
    { id: "u", kind: "user", text: "Does the export run?", at: at(0) },
    { id: "h1", kind: "thinking", text: "Checking the logs first.", at: at(1) },
    { id: "t1", kind: "text", text: "I look at the log.", at: at(2) },
    tool("a", 3),
    { id: "h2", kind: "thinking", text: "The drain ran fine. The export failed on a missing client.", at: at(4) },
    { id: "t2", kind: "text", text: "The drain runs. Now the export.", at: at(5) },
    tool("b", 6),
    { id: "h3", kind: "thinking", text: "", at: at(7) },
    { id: "h4", kind: "thinking", text: "", streaming: true, at: at(8) },
  ], (it) => it.input.command);
  assert.deepEqual(phases.map((p) => [p.title, p.seq.map((s) => s.id), p.outcome, p.plan]), [
    ["Does the export run?", ["h1", "a"], "The drain runs.", "I look at the log."],
    ["Now the export.", ["h2", "b"], "", ""],
    ["Thinking", ["h4"], "", ""],
  ], "a thought shown empty is left out; one streaming in, still without words, opens its phase");
});

test("the answer's lines: its paragraphs and list items as it wrote them", () => {
  assert.deepEqual(linesOf("The drain runs.\n\nWhat stands:\n- **Apply:** rolled out\n- No gate\n```\ncode\n```"), [
    { li: false, text: "The drain runs." }, { li: false, text: "What stands:" }, { li: true, text: "Apply: rolled out" }, { li: true, text: "No gate" },
  ]);
});
