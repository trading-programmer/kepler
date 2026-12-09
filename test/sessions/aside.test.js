// The assistant beside a session (assistant/sessionAside.js): the state of things written from the session's items
// with what the knowledge net and the atlas add, a conversation about it the session never sees, and notes into it —
// the assistant's own (an answer's "tell") or a hint's, sent by the owner — which arrive as the assistant's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAside, transcriptOf } from "../../assistant/sessionAside.js";

const ITEMS = [
  { id: "u1", kind: "user", text: "Retry failed charges with backoff (BILL-305)." },
  { id: "t1", kind: "text", text: "I'll change retry.js and add a migration." },
  { id: "c1", kind: "tool", name: "Edit", input: { file_path: "C:/repo/src/charges/retry.js" }, state: "done" },
  { id: "c2", kind: "tool", name: "Bash", input: { command: "npm test", description: "Run the tests" }, state: "error" },
  { id: "a1", kind: "ask", tool: "Bash", input: { command: "npm run db:migrate" }, title: "Run the migration", state: "open" },
];

function fakes({ json = null, text = "", facts = [], hints = [] } = {}) {
  const asked = [], sent = [], searched = [];
  const aside = createAside({
    llm: async (args) => { asked.push(args); return { json, text }; },
    search: async (q) => { searched.push(q); return facts; },
    hints: async () => hints,
    host: {
      list: () => [{ key: "k1", title: "Retry failed charges", cwd: "C:/repo", status: "waiting" }],
      itemsAfter: () => ITEMS,
      send: (key, t, o) => { sent.push({ key, t, o }); return "m1"; },
    },
    model: () => "claude-haiku-test",
  });
  return { aside, asked, sent, searched };
}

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

test("the state of things: the model's JSON from the transcript, the facts and the atlas's untouched partners; kept, as of its steps", async () => {
  const { aside, asked } = fakes({
    json: { goal: "Backoff for failed charges", done: ["Changed retry.js", " "], now: "Waits for the migration's OK", open: ["Run the tests"], decisions: [],
      hints: [{ text: "Tom reviews charge logic", message: "Tom Berg reviews charge changes — ask for his review." }, { text: "" }] },
    facts: [{ content: "Tom Berg reviews every change to the charge logic.", createdAt: "2026-12-01T10:00:00Z" }],
    hints: [{ path: "test/charges", repo: "billing-api", share: 0.9, with: "src/charges/retry.js" }],
  });
  const s = await aside.situation("k1");
  assert.equal(asked[0].caller, "session-aside");
  assert.equal(asked[0].model, "claude-haiku-test");
  assert.match(asked[0].question, /<transcript>\n.*Retry failed charges with backoff/s);
  assert.match(asked[0].question, /Tom Berg reviews every change to the charge logic\. \(2026-12-01\)/);
  assert.match(asked[0].question, /test\/charges \(billing-api\): with src\/charges\/retry\.js in 90 % of their changes/);
  assert.deepEqual(s.situation.done, ["Changed retry.js"]);
  assert.equal(s.situation.now, "Waits for the migration's OK");
  assert.equal(s.situation.hints.length, 1, "a hint without words is dropped");
  assert.equal(s.steps, ITEMS.length);
  assert.ok(s.at);
  assert.deepEqual(aside.state("k1").situation, s.situation, "kept for the pane's next opening");
  assert.match(asked[0].question, /The state of things, as the JSON object — in English\.$/);
});

test("with nothing from the knowledge net or the atlas, there are no hints: one would be the transcript retold", async () => {
  const { aside, asked } = fakes({ json: { goal: "Backoff", done: [], now: "", open: [], decisions: [], hints: [{ text: "db/index.js is a stub", message: "Write it" }] } });
  const s = await aside.situation("k1");
  assert.deepEqual(s.situation.hints, []);
  assert.doesNotMatch(asked[0].question, /knowledge net|the atlas\)/);
});

test("an answer that came back unreadable is an error, not an empty state; an unknown session is a 404", async () => {
  await assert.rejects(fakes({ text: "Sorry." }).aside.situation("k1"), /unreadable/);
  await assert.rejects(fakes().aside.situation("nope"), { status: 404 });
  assert.throws(() => fakes().aside.state("nope"), { status: 404 });
});

test("a question beside the session: answered from the transcript, kept with the conversation; a note it decided on goes into the session as the assistant's", async () => {
  const { aside, asked, sent } = fakes({ json: { answer: "It waits for your OK on the migration.", tell: "" } });
  let s = await aside.ask("k1", "Why does it stop?");
  assert.equal(s.chat.length, 1);
  assert.deepEqual([s.chat[0].q, s.chat[0].a, s.chat[0].told], ["Why does it stop?", "It waits for your OK on the migration.", null]);
  assert.equal(sent.length, 0);
  assert.match(asked[0].question, /asks: Why does it stop\?\n\n\(The JSON object; the answer in English\.\)$/);

  const told = fakes({ json: { answer: "Done, I told it.", tell: "Please also add a test for the backoff." } });
  s = await told.aside.ask("k1", "Tell it to add a test");
  assert.deepEqual(told.sent.map((x) => [x.key, x.t, x.o.from]), [["k1", "Please also add a test for the backoff.", "kepler"]]);
  // the session reads a note as the assistant's, never as a new task of the owner's, and with the lines a task from Kepler gets
  assert.match(told.sent[0].o.context, /not a new task/);
  assert.match(told.sent[0].o.context, /Do not push, merge, deploy/);
  assert.equal(s.chat[0].told, "Please also add a test for the backoff.");
  await told.aside.ask("k1", "And now?");
  assert.match(told.asked[1].question, /Your conversation with .* so far:\n.*Tell it to add a test\n.*Done, I told it\.\n.*told the session: Please also add a test/s);

  await assert.rejects(aside.ask("k1", "  "), { status: 400 });
});

test("a hint's note the owner sends goes into the session as the assistant's and shows in the conversation", () => {
  const { aside, sent } = fakes();
  const s = aside.tell("k1", "Tom Berg reviews charge changes.");
  assert.deepEqual(sent.map((x) => [x.key, x.t, x.o.from]), [["k1", "Tom Berg reviews charge changes.", "kepler"]]);
  assert.match(sent[0].o.context, /not a new task.*Do not push, merge, deploy/s);
  assert.equal(s.chat.at(-1).told, "Tom Berg reviews charge changes.");
  assert.throws(() => aside.tell("k1", " "), { status: 400 });
});
