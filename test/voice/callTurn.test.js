// The phone call about an urgent question: which spoken answers pick an option
// (and so skip the chat agent), and the turns a call takes. In memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { ingest, createCard, bindCard, openCards } from "../../assistant/deck.js";
import { matchOption, callTurn, callCardId, CALL_START } from "../../assistant/callTurn.js";

getConfig().identity = { ownerName: "Alex Morgan", assistantName: "Kepler", language: "en", timezone: "UTC" };

const options = ["Yes, today", "No, tomorrow"];

test("a spoken answer picks an option by its words, number or a bare yes/no", () => {
  assert.equal(matchOption("Yes today please", options), "Yes, today");
  assert.equal(matchOption("take the second", options), "No, tomorrow");
  assert.equal(matchOption("Option 1.", options), "Yes, today");
  assert.equal(matchOption("No.", options), "No, tomorrow");
  assert.equal(matchOption("Yes", options), "Yes, today");
  assert.equal(matchOption("Do it today.", options), "Yes, today");
  assert.equal(matchOption("rather tomorrow", options), "No, tomorrow");
  assert.equal(matchOption("today not, rather tomorrow", options), null); // both: ambiguous
});

test("the answer words of every language count", () => {
  assert.equal(matchOption("nimm die zweite", options), "No, tomorrow");
  assert.equal(matchOption("Ja, heute noch", ["Ja, heute noch", "Nein, morgen"]), "Ja, heute noch");
});

test("questions and chatter never pick an option", () => {
  assert.equal(matchOption("What does option two mean exactly?", options), null);
  assert.equal(matchOption("how long would that take", options), null);
  assert.equal(matchOption("hm, let me think", options), null);
  assert.equal(matchOption("one or two, no idea", options), null); // both numbers: ambiguous
  assert.equal(matchOption("", options), null);
});

test("an answer that says more than its option, or the opposite of it, goes to the agent whole", () => {
  assert.equal(matchOption("Yes, but in two hours", options), null);
  assert.equal(matchOption("yes the second", options), null);           // yes, but the second is the no
  assert.equal(matchOption("No, do the first", options), null);         // a no and a number: unclear
  assert.equal(matchOption("Merge, but only after the second review", ["Merge", "Wait"]), null);
  assert.equal(matchOption("Merge", ["Merge", "Wait"]), "Merge");
  assert.equal(matchOption("Not today", ["Now", "Not today"]), "Not today"); // its own words are no qualifier
});

test("a call: the opening from the card, an option answers it, a question goes to the agent", () => {
  assert.equal(callCardId("dashboard:call:abc123"), "abc123");
  assert.equal(callCardId("dashboard:owner"), null);

  ingest({ hook_event_name: "Stop", session_id: "call-s", cwd: "C:/x" });
  const id = createCard({ cwd: "C:/x", question: "Build PROJ-123 today?", options, urgent: true });
  bindCard(id, "call-s");

  assert.match(callTurn(id, CALL_START).reply, /^Alex, urgent question from .*Build PROJ-123 today\? Option 1: Yes, today\. Option 2: No, tomorrow\. What do you say\?$/);
  const q = callTurn(id, "What does that cost in tokens?");
  assert.equal(q.reply, undefined);
  assert.match(q.agentPrompt, /question from x: [\s\S]*say the option[\s\S]*\nWhat does that cost in tokens\?$/);

  assert.match(callTurn(id, "the first").reply, /^Got it: Yes, today\./);
  assert.equal(openCards().some((c) => c.id === id), false);
  assert.match(callTurn(id, "the second").reply, /already answered/);
});
