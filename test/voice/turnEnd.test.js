// Whether someone is done talking (assistant/turnEnd.js): one process answers the questions in their order, its cost is
// counted per question, and its end is told to all who wait.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTurnEnd } from "../../assistant/turnEnd.js";

process.env.ANTHROPIC_API_KEY ||= "sk-test"; // claudeEnv wants one; nothing is called

// A process that answers with what `answer` says; the cost it reports is its own so far.
function fakeQuery(answer) {
  const runs = [];
  return { runs, query({ prompt, options }) {
    const run = { options, asked: [], closed: false };
    runs.push(run);
    const it = (async function* () {
      for await (const m of prompt) { run.asked.push(m.message.content); const result = answer(m.message.content); if (result instanceof Error) throw result; yield { type: "assistant" }; yield { type: "result", result, usage: {}, total_cost_usd: run.asked.length }; }
    })();
    return Object.assign(it, { close() { run.closed = true; } });
  } };
}

test("one process for all questions, each answered, each with its own cost", async () => {
  const f = fakeQuery((t) => (t.endsWith("müssen.") ? '{"done": false}' : '```json\n{"done":true}\n```')), costs = [];
  const end = createTurnEnd({ query: f.query, usable: () => true, record: (e) => costs.push(e.resultEvent.total_cost_usd) });
  end.open();
  assert.deepEqual(await Promise.all([end.done("Die müssen."), end.done("Ja, mach.")]), [false, true]);
  assert.equal(await end.done("Gut."), true);
  assert.deepEqual([f.runs.length, f.runs[0].asked, costs, f.runs[0].options.tools], [1, ["Die müssen.", "Ja, mach.", "Gut."], [1, 1, 1], []]);
  end.close();
  assert.equal(f.runs[0].closed, true);
});

test("an answer that is none, a process that fails, one closed meanwhile: said; the next question starts another", async () => {
  const f = fakeQuery((t) => (t === "break" ? new Error("no login") : t === "odd" ? "Well…" : '{"done": true}'));
  const end = createTurnEnd({ query: f.query, usable: () => true, record() {} });
  await assert.rejects(end.done("odd"), /no \{"done"/);
  await assert.rejects(end.done("break"), /no login/);
  assert.equal(await end.done("a"), true);
  assert.equal(f.runs.length, 2);
  const waiting = end.done("b");
  end.close();
  await assert.rejects(waiting, /the microphone is off/);
});

test("without Claude nobody knows", async () => {
  const end = createTurnEnd({ query: () => { throw new Error("not asked"); }, usable: () => false });
  end.open();
  assert.equal(await end.done("Die müssen."), null);
  end.close();
});

test("after many questions a new process takes over", async () => {
  const f = fakeQuery(() => '{"done": true}'), end = createTurnEnd({ query: f.query, usable: () => true, record() {} });
  for (let i = 0; i < 41; i++) await end.done(`${i}`);
  assert.deepEqual(f.runs.map((r) => [r.asked.length, r.closed]), [[40, true], [1, false]]);
  end.close();
});
