// The knowledge eval (scripts/eval-knowledge.mjs): each question goes to the tool a session uses, its score is the share
// of its patterns the answer holds, and a question set that is not one is refused by name. A tiny made-up net in
// core/db.js's in-memory database (node --test); the eval itself opens the live one read-only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import db, { insertMemory, replaceAtlasGraph } from "../../core/db.js";
import { evaluate, readQuestions, scoreAnswer } from "../../scripts/eval-knowledge.mjs";

const node = (key, p) => ({ key, repo: "shop", kind: "unit", path: p, name: p, commits: 5, lastChangedAt: "2026-11-20", activation: 10 });
await replaceAtlasGraph({
  files: { shop: [["src/invoices/InvoiceExport.cs", "code:shop/src/invoices"], ["src/auth/LoginRetry.cs", "code:shop/src/auth"]] },
  nodes: [node("code:shop/src/invoices", "src/invoices"), node("code:shop/src/auth", "src/auth")],
  edges: [], changed: [], members: [], clusters: [], events: [], at: new Date().toISOString(),
});
const oneHot = (i) => Array.from({ length: 512 }, (_, k) => (k === i ? 1 : 0));
insertMemory({ content: "PROJ-12: the invoice export times out on a full quota; Sam Rivera raised the limit.", embedding: oneHot(3), source: "session", entities: ["repo:shop", "ticket:PROJ-12"] });

test("a question's score is the share of its patterns the answer holds", () => {
  assert.deepEqual(scoreAnswer("the invoice export times out", { expect: "times out" }), { score: 1, missed: [] });
  assert.deepEqual(scoreAnswer("the invoice export times out", { expect: ["export", "quota"] }), { score: 0.5, missed: ["quota"] });
  assert.deepEqual(scoreAnswer("Times Out", { expect: "times out", flags: "i" }), { score: 1, missed: [] });
});

test("each question goes to its tool on the net; a miss scores 0, a failing tool says why", async () => {
  const questions = [
    { tool: "atlas", question: "invoice export", expect: "InvoiceExport" },
    { tool: "atlas", question: "login retry", expect: ["src/auth", "LoginRetry", "PasswordReset"] },
    { tool: "search", question: "why does PROJ-12 time out", expect: ["quota", "Sam Rivera"] },
    { tool: "search", question: "who owns the billing service", expect: "Priya" },
  ];
  // The embedding service down: the search answers from entities and literals, as a session's would.
  const r = await evaluate(db, questions, { caller: null, embed: async () => { throw new Error("no embeddings in a test"); } });
  assert.deepEqual(r.map((x) => [x.tool, x.score]), [["atlas", 1], ["atlas", 2 / 3], ["search", 1], ["search", 0]]);
  assert.deepEqual(r[1].missed, ["PasswordReset"]);
  assert.match(r[3].text, /Semantic search unavailable/);
  const broken = await evaluate({ prepare() { throw new Error("no such table"); } }, [questions[0]], { embed: async () => null });
  assert.deepEqual([broken[0].score, broken[0].text], [0, "THREW: no such table"]);
});

test("a question set is read whole or refused by name; the shipped example is one", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-eval-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (set) => { const f = path.join(dir, `${Math.random()}.json`); fs.writeFileSync(f, JSON.stringify(set)); return f; };
  assert.throws(() => readQuestions(write({ questions: [] })), /at least one question/);
  assert.throws(() => readQuestions(write({ questions: [{ tool: "grep", question: "x", expect: "x" }] })), /question 1: tool is one of atlas, search/);
  assert.throws(() => readQuestions(write({ questions: [{ tool: "atlas", question: "x", expect: [] }] })), /question 1: expect/);
  assert.throws(() => readQuestions(write({ questions: [{ tool: "atlas", question: "x", expect: "(" }] })), /Invalid regular expression/);
  const example = readQuestions(new URL("../../examples/eval/knowledge-questions.example.json", import.meta.url));
  assert.ok(example.questions.length >= 3);
});
