// Kepler's own model calls on GitHub Copilot (core/acpLlm.js, core/providers.js): the isolated process, the one rule for
// models, routing by llm.chatProvider / llm.backgroundProvider, the day's premium-request cap, and runs over ACP.
// Against a stand-in agent (fake-copilot-llm.mjs); no real Copilot is started.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createCopilotLlm, useCopilotLlmForTests, useCopilotLoginForTests, promptText, usageOf, SHELL_TOOLS } from "../../core/acpLlm.js";
import { dispatchChat } from "../../core/llm.js";
import { callBrainLlm } from "../../brain/llm.js";
import { startRun } from "../../assistant/runs.js";
import { claudeReserve, forOwner, isReserved, requestsToday, resetReserveForTests } from "../../assistant/claudeReserve.js";
import { backgroundAgent } from "../../assistant/agents/quota.js";
import { getSessionRun, readRecentUsage, readLatestRunEvent } from "../../core/db.js";
import { getConfig } from "../../core/config.js";

const HERE = path.dirname(fileURLToPath(import.meta.url)).replace(/\\/g, "/");
const LOGIN = () => ({ host: "https://github.com", login: "alex" });
const cfg = getConfig();
const saved = { agents: cfg.agents, llm: cfg.llm, copilot: cfg.copilot };
const homes = [];
const newHome = () => { const h = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-copilot-test-")); homes.push(h); return h; };
const llms = [];
const newLlm = (home = newHome()) => { const l = createCopilotLlm({ home, login: LOGIN }); llms.push(l); return l; };
const seen = (r) => JSON.parse(r.text);

before(() => { cfg.agents = { copilot: { command: "node", args: [`${HERE}/fake-copilot-llm.mjs`] } }; useCopilotLoginForTests(LOGIN); });
beforeEach(() => { resetReserveForTests(); cfg.llm = {}; cfg.copilot = {}; });
after(async () => {
  for (const l of llms) l.close();
  useCopilotLlmForTests(null);
  useCopilotLoginForTests(null);
  resetReserveForTests();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete cfg[k]; else cfg[k] = v; }
  // The stand-ins are killed asynchronously (taskkill on Windows): their folders free a moment later.
  await new Promise((r) => setTimeout(r, 1000));
  // A virus scanner may still hold one: a temp folder left behind fails no test.
  for (const h of homes) try { fs.rmSync(h, { recursive: true, force: true, maxRetries: 100, retryDelay: 100 }); } catch (e) { console.warn(`could not remove ${h}: ${e.code}`); }
});

test("the prompt and the usage as Kepler keeps them: instructions in front, cache reads and writes apart", () => {
  assert.equal(promptText("Be brief.", "Hi"), "<instructions>\nBe brief.\n</instructions>\n\nHi");
  assert.equal(promptText(null, ""), "(no text)");
  assert.deepEqual(usageOf({ inputTokens: 100, cachedReadTokens: 40, cachedWriteTokens: 10, outputTokens: 5 }), { input: 50, output: 5, cacheCreate: 10, cacheRead: 40 });
});

test("a call: an isolated Copilot (own home, empty folder, no instructions, no tools), the model's final words only", async () => {
  const home = newHome();
  const r = await newLlm(home).ask({ systemInstruction: "Be brief.", question: "Hi", model: "cheap" });
  const s = seen(r);
  assert.deepEqual(s.args, ["--no-custom-instructions", "--disable-builtin-mcps", "--available-tools=none"]);
  // Real paths: macOS's temp folder is /var, a link to /private/var, and the folders handed on are resolved.
  assert.equal(fs.realpathSync(s.home), fs.realpathSync(path.join(home, "home")));
  assert.equal(fs.realpathSync(s.cwd), fs.realpathSync(path.join(home, "work")));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, "home", "config.json"), "utf8")).lastLoggedInUser, { host: "https://github.com", login: "alex" });
  assert.equal(s.prompt, "<instructions>\nBe brief.\n</instructions>\n\nHi");
  assert.equal(s.model, "cheap");
  assert.equal(r.model, "cheap");
  assert.equal(r.requests, 0.33);
  assert.equal(r.stopReason, "end_turn");
});

test("Copilot's default model when none is set; a model Copilot does not offer is refused by name", async () => {
  const l = newLlm();
  const r = await l.ask({ question: "Hi" });
  assert.equal(seen(r).model, "big");
  assert.equal(r.requests, 3);
  await assert.rejects(l.ask({ question: "Hi", model: "claude-haiku-5-5" }), /"claude-haiku-5-5" is not one of Copilot's models here \(cheap, big\)/);
});

test("every tool call is refused; images go as content blocks", async () => {
  const l = newLlm();
  assert.equal(seen(await l.ask({ question: "TOOL please" })).tool, "n");
  assert.equal(seen(await l.ask({ question: "look", images: [{ base64: "aGk=", contentType: "image/png" }] })).images, 1);
});

test("calls at the same time each get their own answer from the one process", async () => {
  const l = newLlm();
  const [a, b] = await Promise.all([l.ask({ question: "SLOW one" }), l.ask({ question: "two" })]);
  assert.equal(seen(a).prompt, "SLOW one");
  assert.equal(seen(b).prompt, "two");
  assert.equal(seen(a).pid, seen(b).pid);
});

test("a process that died is started again by the next call", async () => {
  const l = newLlm();
  const first = seen(await l.ask({ question: "Hi" })).pid;
  await assert.rejects(l.ask({ question: "DIE" }), /exited/);
  const again = seen(await l.ask({ question: "Hi" })).pid;
  assert.notEqual(again, first);
});

test("sessions older than a day are removed when the process starts", async () => {
  const home = newHome();
  const sessions = path.join(home, "home", "session-state");
  fs.mkdirSync(path.join(sessions, "old"), { recursive: true });
  fs.mkdirSync(path.join(sessions, "new"), { recursive: true });
  const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000);
  fs.utimesSync(path.join(sessions, "old"), twoDaysAgo, twoDaysAgo);
  await newLlm(home).ask({ question: "Hi" });
  assert.deepEqual(fs.readdirSync(sessions).sort(), ["new"]);
});

test("routing: background work on Copilot gets copilot.fastModel, what the owner starts copilot.model; a caller's Claude model is ignored", async () => {
  useCopilotLlmForTests(newLlm());
  cfg.llm = { backgroundProvider: "copilot", chatProvider: "copilot" };
  cfg.copilot = { model: "big", fastModel: "cheap" };
  const bg = await dispatchChat({ caller: "digest", question: "Sum up", systemInstruction: "x", claudeContext: { model: "claude-haiku-5-5", maxTurns: 1 } });
  assert.equal(seen(bg).model, "cheap");
  assert.deepEqual(bg.toolsUsed, []);
  const mine = await dispatchChat({ caller: "research", interactive: true, question: "Look", systemInstruction: "x", claudeContext: { model: "claude-opus-5-5" } });
  assert.equal(seen(mine).model, "big");
  const deltas = [];
  await forOwner(() => dispatchChat({ caller: "holodeck", question: "Draw", systemInstruction: "x", claudeContext: { onTextDelta: (t) => deltas.push(t) } }));
  assert.ok(deltas.join("").startsWith("draft{"), "the model's words stream, Copilot's notice does not");
  const brain = await callBrainLlm({ caller: "reflect", model: "claude-haiku-5-5", systemInstruction: "x", question: "y" });
  assert.equal(brain.json.model, "cheap");
  assert.equal(brain.costUsd, 0);
  assert.deepEqual([brain.tokensInFresh, brain.tokensInCacheRead, brain.tokensOut], [50, 40, 5]);
  const [last] = readRecentUsage(1);
  assert.deepEqual([last.caller, last.model, last.requests, last.costUsd], ["reflect", "cheap", 0.33, null]);
  assert.equal(backgroundAgent(), "copilot");
});

test("the day's premium requests: background work on Copilot waits once copilot.dailyRequests are used; the owner's calls never", async () => {
  useCopilotLlmForTests(newLlm());
  cfg.llm = { backgroundProvider: "copilot", chatProvider: "copilot" };
  cfg.copilot = { fastModel: "big", dailyRequests: 4 };
  await dispatchChat({ caller: "digest", question: "one", systemInstruction: "x" });
  assert.equal(requestsToday(), 3);
  assert.equal(claudeReserve(), null);
  await dispatchChat({ caller: "digest", question: "two", systemInstruction: "x" });
  const r = claudeReserve();
  assert.deepEqual([r.kind, r.usedRequests, r.limitRequests], ["requests", 6, 4]);
  await assert.rejects(dispatchChat({ caller: "digest", question: "three", systemInstruction: "x" }), isReserved);
  await assert.rejects(callBrainLlm({ caller: "reflect", systemInstruction: "x", question: "y" }), isReserved);
  assert.throws(() => startRun({ title: "Fact check: #1", input: "y" }), isReserved);
  // The owner's: not held, not counted.
  await dispatchChat({ caller: "research", interactive: true, question: "mine", systemInstruction: "x" });
  await forOwner(() => callBrainLlm({ caller: "operator", systemInstruction: "x", question: "y" }));
  assert.equal(requestsToday(), 6);
  cfg.copilot.dailyRequests = 1.5;
  assert.throws(() => claudeReserve(), /copilot.dailyRequests must be a whole number/);
});

test("a setting's own Copilot model (copilot:<id>) goes to Copilot on that model while background work is on Claude, held by Copilot's day only", async () => {
  useCopilotLlmForTests(newLlm());
  cfg.llm = { backgroundProvider: "claude", chatProvider: "claude" };
  cfg.copilot = { model: "big", fastModel: "cheap", dailyRequests: 2 };
  // Claude's own day is spent: a Claude call would wait, the Copilot pick does not.
  const budget = cfg.budget;
  cfg.budget = { ...budget, dailyUsd: 0 };
  try {
    assert.equal(claudeReserve().kind, "budget");
    const research = await dispatchChat({ caller: "research", interactive: true, question: "Look", systemInstruction: "x", claudeContext: { model: "copilot:big" } });
    assert.equal(seen(research).model, "big");
    const miner = await callBrainLlm({ caller: "session-miner", model: "copilot:cheap", systemInstruction: "x", question: "y" });
    assert.equal(miner.json.model, "cheap");
    assert.equal(requestsToday(), 0.33); // the research was the owner's: not counted
    const triage = await dispatchChat({ caller: "mail-triage", question: "y", systemInstruction: "x", claudeContext: { model: "copilot:cheap" } });
    assert.equal(seen(triage).model, "cheap"); // background, while Claude's day is spent
    assert.equal(requestsToday(), 0.66);
    const { runId } = startRun({ title: "Fact check: #3", input: "check it", readOnly: "strict", model: "copilot:cheap" });
    let run;
    for (let i = 0; i < 100 && !["done", "failed"].includes((run = getSessionRun(runId))?.status); i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual([run.status, run.model, run.requests], ["done", "cheap", 0.33]);
    // Copilot's day used: background picks wait, the owner's do not.
    await callBrainLlm({ caller: "session-miner", model: "copilot:big", systemInstruction: "x", question: "y" });
    await assert.rejects(callBrainLlm({ caller: "session-miner", model: "copilot:cheap", systemInstruction: "x", question: "y" }), isReserved);
    await assert.rejects(dispatchChat({ caller: "mail-triage", question: "y", systemInstruction: "x", claudeContext: { model: "copilot:cheap" } }), isReserved);
    assert.throws(() => startRun({ title: "Fact check: #4", input: "y", model: "copilot:cheap" }), isReserved);
    await dispatchChat({ caller: "research", interactive: true, question: "mine", systemInstruction: "x", claudeContext: { model: "copilot:cheap" } });
  } finally { cfg.budget = budget; }
});

test("a run with background work on Copilot goes over ACP on copilot.model, isolated, and counts its requests", async () => {
  cfg.llm = { backgroundProvider: "copilot" };
  cfg.copilot = { model: "cheap" };
  const { runId } = startRun({ title: "Fact check: #2", input: "check it", readOnly: "strict" });
  let run;
  for (let i = 0; i < 100 && !["done", "failed"].includes((run = getSessionRun(runId))?.status); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(run.status, "done", run.error ?? "");
  assert.equal(run.model, "cheap");
  assert.equal(run.requests, 0.33);
  assert.equal(requestsToday(), 0.33);
  // Its own home, no instruction files; a reading run sees Copilot's reading built-ins, its shell and its MCP servers.
  // The run's result is all it said this turn (Copilot's notice and the draft before the stand-in's JSON).
  const said = readLatestRunEvent(runId, "result").summary;
  const s = JSON.parse(said.slice(said.indexOf("{")));
  assert.deepEqual(s.args.slice(0, 2), ["--no-custom-instructions", "--disable-builtin-mcps"]);
  // Its shell too (every command asked for and judged by the fence), never a tool that edits or types into a shell.
  assert.match(s.args[2], new RegExp(`^--available-tools=view,glob,grep,rg,web_fetch,${SHELL_TOOLS.join(",")}(,|$)`));
  assert.doesNotMatch(s.args[2], /edit|create|write_/);
  assert.match(s.home.replace(/\\/g, "/"), /\/home$/);
});
