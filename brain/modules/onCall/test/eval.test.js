// The watchdog eval (brain/modules/onCall/eval): a past round's evidence without its conclusion, the decision prompt per
// variant, and how decisions score against the owner's answers. No model is called here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { evidenceOf } from "../eval/cases.js";
import { decisionPrompt, readDecision, score, VARIANTS } from "../eval/decide.js";

test("the evidence is the run's tool calls and results, never its own reasoning", () => {
  const jsonl = [
    { type: "assistant", message: { content: [{ type: "thinking", thinking: "it must be the deploy" }, { type: "tool_use", id: "t1", name: "mcp__logs__query", input: { region: "a" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "rows: 3 errors" }] }] } },
    { type: "assistant", message: { content: [{ type: "text", text: "Conclusion: alert, the deploy broke it" }] } },
  ].map((l) => JSON.stringify(l)).join("\n");
  const e = evidenceOf(jsonl);
  assert.match(e, /### mcp__logs__query \{"region":"a"\}\nrows: 3 errors/);
  assert.doesNotMatch(e, /deploy/);
});

test("each variant adds its rules; the answers variant only what the owner answered before the case", () => {
  const c = { id: 5, at: "2026-10-10T08:00:00Z", trigger: { morning: true }, earlier: [], ignores: [], evidence: "x" };
  const history = [
    { id: 1, at: "2026-10-01T08:00:00Z", answeredAt: "2026-10-01T09:00:00Z", answer: "wrong", reason: "release under way", verdict: { title: "Errors in eu prod" } },
    { id: 9, at: "2026-10-12T08:00:00Z", answeredAt: "2026-10-12T09:00:00Z", answer: "right", reason: null, verdict: { title: "Later one" } },
  ];
  assert.doesNotMatch(decisionPrompt(c, "baseline", { history }).system, /The owner's answers/);
  const p = decisionPrompt(c, "answers", { history }).system;
  assert.match(p, /Errors in eu prod → wrong: release under way/);
  assert.doesNotMatch(p, /Later one/);
  assert.match(decisionPrompt(c, "all", { history }).system, /chronic defect[\s\S]*Errors in eu prod|Errors in eu prod[\s\S]*chronic defect/);
  for (const v of Object.keys(VARIANTS)) assert.doesNotMatch(decisionPrompt(c, v, { history }).system, /German|vehicle/i, v);
});

test("with --draft the round's own alert goes along as the thing to judge; without it, nothing of its conclusion", () => {
  const c = { id: 5, at: "2026-10-10T08:00:00Z", trigger: { morning: true }, earlier: [], ignores: [], evidence: "x",
    verdict: { alert: true, confidence: "high", scope: "eu prod", title: "Storage open", message: "since 07:22", check: "the firewall" } };
  const plain = decisionPrompt(c, "baseline", { history: [] });
  assert.doesNotMatch(plain.question, /Storage open|The owner's brief/);
  assert.match(decisionPrompt(c, "baseline", { history: [], brief: "Only prod matters." }).question, /The owner's brief — what to watch[^\n]*\nOnly prod matters\./);
  const judged = decisionPrompt(c, "baseline", { history: [], draft: true });
  assert.match(judged.question, /draft alert \(high confidence, eu prod\): Storage open\nsince 07:22\nFirst check: the firewall/);
  assert.match(judged.system, /whether their alert goes out/);
  assert.doesNotMatch(decisionPrompt({ ...c, verdict: { alert: false, title: "quiet" } }, "baseline", { history: [], draft: true }).question, /quiet/);
});

test("decisions score against his answers: right should alert, wrong and ignore should not; quiet rounds count added alerts", () => {
  const verdict = (alert, confidence = "high") => readDecision("```json\n" + JSON.stringify({ alert, confidence, title: "t", message: "m", check: "c" }) + "\n```");
  assert.equal(verdict(true, "low").alert, false); // low confidence alerts no one
  const s = score([
    { answer: "right", decision: verdict(true) }, { answer: "right", decision: verdict(false) },
    { answer: "wrong", decision: verdict(true) }, { answer: "ignore", decision: verdict(false) },
    { answer: "other", decision: verdict(true) }, { answer: null, decision: verdict(true) }, { answer: "right", decision: null },
  ]);
  assert.deepEqual([s.tp, s.fn, s.fp, s.tn, s.quiet, s.quietAlerts, s.undecided, s.precision, s.recall], [1, 1, 1, 1, 1, 1, 1, 0.5, 0.5]);
});
