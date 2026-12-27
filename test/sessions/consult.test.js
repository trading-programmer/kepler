// A session asked from elsewhere (assistant/sessionConsult.js): what its transcript shows the model, and what comes back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createConsult, transcriptOf } from "../../assistant/sessionConsult.js";

const ITEMS = [
  { id: "u1", kind: "user", text: "Retry failed charges with backoff (BILL-305)." },
  { id: "t1", kind: "text", text: "I'll change retry.js and add a migration." },
  { id: "c1", kind: "tool", name: "Edit", input: { file_path: "C:/repo/src/charges/retry.js" }, state: "done" },
  { id: "c2", kind: "tool", name: "Bash", input: { command: "npm test", description: "Run the tests" }, state: "error" },
  { id: "a1", kind: "ask", tool: "Bash", input: { command: "npm run db:migrate" }, title: "Run the migration", state: "open" },
];

test("the transcript: who said what, each tool call in a line, a failed one and an open question marked; a long one keeps its first prompt", () => {
  const t = transcriptOf(ITEMS, { owner: "Alex", name: "Kepler" });
  assert.match(t, /^Alex: Retry failed charges with backoff \(BILL-305\)\./);
  assert.match(t, /Session: I'll change retry\.js/);
  assert.match(t, /· Edit: C:\/repo\/src\/charges\/retry\.js\n/);
  assert.match(t, /· Bash: Run the tests \(failed\)/);
  assert.match(t, /Session asks Alex: Run the migration — waiting for an answer/);
  assert.match(transcriptOf([{ kind: "user", text: "Do it", from: "kepler" }], { owner: "Alex", name: "Kepler" }), /^Kepler \(for Alex\): Do it/);
  const long = [ITEMS[0], ...Array.from({ length: 400 }, (_, i) => ({ kind: "text", text: `step ${i} ${"x".repeat(300)}` }))];
  const cut = transcriptOf(long, { owner: "Alex", name: "Kepler", max: 5000 });
  assert.ok(cut.length <= 5000);
  assert.match(cut, /^Alex: Retry failed charges/);
  assert.match(cut, /step 399/);
});

test("a question: the transcript answers it or says it does not; no such session, no question and no readable answer are errors", async () => {
  const asked = [], replies = [{ known: true, answer: "Green since noon." }, { known: false, answer: "" }, { known: true, answer: "" }, null];
  const consult = createConsult({
    llm: async (args) => { asked.push(args); return { json: replies.shift() }; },
    host: { list: () => [{ key: "k1", title: "Charges", cwd: "C:/repo", status: "idle" }], itemsAfter: () => ITEMS }, model: () => "claude-haiku-test",
  });
  assert.deepEqual(await consult("k1", "Is it green?"), { known: true, answer: "Green since noon." });
  assert.equal(asked[0].caller, "session-consult");
  assert.match(asked[0].question, /<transcript>[^]*asks: Is it green\?/);
  assert.deepEqual(await consult("k1", "Can it fly?"), { known: false, answer: "" });
  assert.equal((await consult("k1", "x")).known, false, "an empty answer answers nothing");
  await assert.rejects(consult("k1", "x"), /unreadable/);
  await assert.rejects(consult("k2", "x"), { status: 404 });
  await assert.rejects(consult("k1", " "), { status: 400 });
});
