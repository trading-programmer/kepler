// The background budget (assistant/claudeReserve.js): background work on Claude stops for the rest of the local day once
// it has spent budget.dailyUsd; an API refusal (rate limit, billing) pauses it for a while. What the owner started — and
// what it calls on its way — is never held and never counted.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { claudeReserve, refusalOf, refusalOfError, noteRefusal, noteSpend, spentToday, budgetQuota, holdForReserve, forOwner, isReserved, resetReserveForTests, localDay } from "../../assistant/claudeReserve.js";
import { agentQuota, planFull } from "../../assistant/agents/quota.js";
import { recordUsage } from "../../core/usage.js";
import { callBrainLlm } from "../../brain/llm.js";
import { dispatchChat } from "../../core/llm.js";
import { startRun } from "../../assistant/runs.js";
import { getConfig } from "../../core/config.js";
process.env.ANTHROPIC_API_KEY ??= "test-key"; // core/llm.js claudeEnv needs one; no test reaches the API

const cfg = getConfig();
const budgetBefore = cfg.budget;
beforeEach(() => { resetReserveForTests(); cfg.budget = { dailyUsd: 3 }; });
after(() => { resetReserveForTests(); if (budgetBefore === undefined) delete cfg.budget; else cfg.budget = budgetBefore; });

test("background spend adds up per local day; at the budget background work is held until the next local midnight", () => {
  noteSpend(1.25);
  noteSpend(1.5);
  assert.equal(spentToday(), 2.75);
  assert.equal(claudeReserve(), null, "under the budget");
  noteSpend(0.3);
  const r = claudeReserve();
  assert.equal(r.kind, "budget");
  assert.equal(r.limitUsd, 3);
  assert.ok(Date.parse(r.reset) > Date.now() && Date.parse(r.reset) - Date.now() <= 25 * 3_600_000);
  assert.match(String(r.since), /^\d{4}-\d\d-\d\dT/);
  assert.equal(spentToday(Date.now() + 26 * 3_600_000), 0, "a new day starts at zero");
  assert.notEqual(localDay(Date.now() + 26 * 3_600_000), localDay());
});

test("a higher budget lets work go on; 0 holds all background work on Claude", () => {
  noteSpend(3.5);
  assert.ok(claudeReserve());
  cfg.budget = { dailyUsd: 10 };
  assert.equal(claudeReserve(), null);
  cfg.budget = { dailyUsd: 0 };
  resetReserveForTests();
  cfg.budget = { dailyUsd: 0 };
  assert.equal(claudeReserve().kind, "budget");
  cfg.budget = { dailyUsd: "lots" };
  assert.throws(() => claudeReserve(), /budget\.dailyUsd must be a number/);
});

test("recordUsage counts a background call's cost, never the owner's", async () => {
  recordUsage({ caller: "test-bg", model: "claude-haiku-5-5", resultEvent: { total_cost_usd: 0.4, usage: {} } });
  recordUsage({ caller: "test-chat", model: "claude-sonnet-5-5", resultEvent: { total_cost_usd: 2, usage: {} }, interactive: true });
  await forOwner(async () => recordUsage({ caller: "test-tool", model: "claude-haiku-5-5", resultEvent: { total_cost_usd: 5, usage: {} } }));
  assert.equal(spentToday(), 0.4);
});

test("the API's refusals: a rate limit, a billing error — an answer about limits is an answer", () => {
  assert.deepEqual(refusalOf({ type: "assistant", error: "rate_limit", message: { content: [] } }), { kind: "rate-limit", reset: null });
  assert.deepEqual(refusalOf({ type: "assistant", error: "billing_error", message: { content: [] } }), { kind: "billing", reset: null });
  assert.deepEqual(refusalOf({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1793530800 } }), { kind: "rate-limit", reset: new Date(1793530800 * 1000).toISOString() });
  assert.equal(refusalOf({ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning" } }), null);
  assert.equal(refusalOf({ type: "result", is_error: true, result: "API Error: 429 rate_limit_error" }).kind, "rate-limit");
  assert.equal(refusalOf({ type: "result", is_error: true, result: "Credit balance is too low" }).kind, "billing");
  assert.equal(refusalOf({ type: "result", is_error: false, result: "We hit the rate limit of 429 twice last week." }), null);
  assert.equal(refusalOfError(new Error("Claude Code returned an error result: API Error: 429 {\"type\":\"rate_limit_error\"}")).kind, "rate-limit");
  assert.equal(refusalOfError(new Error("socket hang up")), null);
});

test("a refusal pauses background work for a while: a few minutes for a rate limit, half an hour for billing", () => {
  noteRefusal({ kind: "rate-limit", reset: null }, "test");
  let r = claudeReserve();
  assert.equal(r.kind, "rate-limit");
  assert.match(r.cause, /refused \(test\)/);
  let left = Date.parse(r.reset) - Date.now();
  assert.ok(left > 4 * 60_000 && left <= 5 * 60_000, `${left} ms`);
  assert.equal(claudeReserve(Date.now() + 6 * 60_000), null, "the pause is over");
  noteRefusal({ kind: "billing", reset: null }, "test");
  left = Date.parse(claudeReserve().reset) - Date.now();
  assert.ok(left > 29 * 60_000 && left <= 30 * 60_000, `${left} ms`);
});

test("the gate holds a background caller, never the owner's — nor what the owner's turn calls on its way", async () => {
  holdForReserve("anything"); // nothing spent: nothing held
  noteSpend(3);
  assert.throws(() => holdForReserve("mail-triage"), (e) => isReserved(e) && /mail-triage waits/.test(e.message) && /background budget/.test(e.message));
  holdForReserve("a chat", { interactive: true });
  await forOwner(async () => {
    await new Promise((r) => setTimeout(r, 5));
    holdForReserve("a tool the owner's turn called");
  });
});

test("the ways to Claude hold a background call before it reaches Claude", async () => {
  noteSpend(3);
  await assert.rejects(callBrainLlm({ caller: "session-miner", model: "claude-haiku-5-5", systemInstruction: "x", question: "y" }), isReserved);
  await assert.rejects(dispatchChat({ useCase: "jenkins-analyzer", question: "y", systemInstruction: "x" }), isReserved);
  assert.throws(() => startRun({ title: "Fact check: #1", input: "y", workspace: "none" }), isReserved);
});

test("Claude's quota is the day's budget; other agents report none", () => {
  noteSpend(2.7);
  const q = agentQuota("claude");
  assert.equal(q.period, "day");
  assert.equal(q.unit, "usd");
  assert.equal(q.used, 2.7);
  assert.equal(q.entitlement, 3);
  assert.equal(q.percentUsed, 90);
  assert.deepEqual(budgetQuota().percentUsed, 90);
  assert.equal(planFull(q).window, "day", "a run that shares the budget waits at 90 %");
  assert.equal(agentQuota("copilot"), null);
});
