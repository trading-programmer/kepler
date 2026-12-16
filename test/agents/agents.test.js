// Agents other than Claude (assistant/agents): the registry, the fence that judges an ACP agent's
// tool calls, the client against a stand-in agent, and the quota reader. No real agent is started.
import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { agents, agent, isAcp } from "../../assistant/agents/index.js";
import { judge } from "../../assistant/agents/fence.js";
import { AcpAgent, tokensOf } from "../../assistant/agents/acp.js";

const HERE = path.dirname(fileURLToPath(import.meta.url)).replace(/\\/g, "/");

test("agents: Claude and Copilot built in; a config entry adds an ACP agent", () => {
  const cfg = { agents: { gemini: { runner: "acp", command: "gemini", args: ["--experimental-acp"], unit: "requests" } } };
  assert.equal(isAcp(agent("claude", {})), false);
  assert.equal(isAcp(agent("copilot", {})), true);
  assert.equal(agents(cfg).gemini.command, "gemini");
  assert.equal(agents(cfg).copilot.unit, "requests");
  assert.throws(() => agent("nope", {}), /unknown agent "nope"/);
  assert.throws(() => agents({ agents: { x: { runner: "acp", unit: "requests" } } }), /needs the command/);
  assert.throws(() => agents({ agents: { x: { runner: "acp", command: "x", args: ["a b"], unit: "tokens" } } }), /needs quoting/);
});

test("the fence: shell calls through the delegate guard, writes only inside the run's folder, reads free", () => {
  const cwd = "C:/code/web-app-review", main = "C:/code/web-app";
  assert.equal(judge({ kind: "execute", rawInput: { command: "npm test" } }, { cwd, main }), null);
  assert.match(judge({ kind: "execute", rawInput: { command: "git push origin master" } }, { cwd, main }), /agent branch/);
  assert.equal(judge({ kind: "execute", rawInput: { command: "git push -u origin agent/1a2b-x" } }, { cwd, main }), null);
  assert.match(judge({ kind: "execute", rawInput: { commands: ["git status", "az login"] } }, { cwd, main }), /cloud CLIs/);
  assert.match(judge({ kind: "execute", rawInput: { command: "git commit -m \"x\n\nCo-authored-by: Copilot <c@github.com>\"" } }, { cwd, main }), /AI attribution/);
  assert.match(judge({ kind: "execute", rawInput: { command: `cd ${main} && git status` } }, { cwd, main }), /main checkout/);
  assert.equal(judge({ kind: "edit", rawInput: { path: "src/app.ts" } }, { cwd, main }), null);
  assert.equal(judge({ kind: "edit", locations: [{ path: `${cwd}/src/app.ts` }] }, { cwd, main }), null);
  assert.match(judge({ kind: "edit", rawInput: { path: "../web-app/src/app.ts" } }, { cwd, main }), /inside the run's folder/);
  assert.match(judge({ kind: "edit", rawInput: { path: "src/app.ts" } }, { cwd, main, readOnly: true }), /only reads/);
  // A strictly reading run's shell (a fact check on Copilot): its reads go, a write in any spelling does not.
  assert.equal(judge({ kind: "execute", rawInput: { command: "git log --oneline -1" } }, { cwd, readOnly: "strict" }), null);
  for (const command of ["New-Item -ItemType File -Path x.txt", "ni x.txt", "powershell -c \"Remove-Item x\""]) {
    assert.match(judge({ kind: "execute", rawInput: { command } }, { cwd, readOnly: "strict" }), /reads the owner's own checkouts/, command);
  }
  assert.match(judge({ kind: "execute", rawInput: { command: "gh pr comment 3 -b x" } }, { cwd, main, readOnly: true }), /only reads/);
  assert.equal(judge({ kind: "read", rawInput: { path: "C:/anywhere" } }, { cwd, main, readOnly: true }), null);
  // An MCP tool that writes, as ACP names it (2026-10-25: kind "other" passed whatever it was).
  assert.match(judge({ kind: "other", title: "ci-jenkins-jenkins_trigger", rawInput: { job: "Release/Stage Deployment V4" } }, { cwd, main }), /no writes through MCP/);
  assert.equal(judge({ kind: "other", title: "ci-jenkins-jenkins_console", rawInput: {} }, { cwd, main }), null);
});

test("a strictly reading run reads no secret file, not with a read, not with a search; other runs' reads stay free", () => {
  const cwd = "C:/code/web-app";
  for (const raw of [{ path: "C:/Kepler/data/secrets.env" }, { file_path: "C:/Users/me/.azure/msal_token_cache.json" }]) {
    assert.match(judge({ kind: "read", rawInput: raw }, { cwd, readOnly: "strict" }) ?? "", /secret/, JSON.stringify(raw));
  }
  assert.match(judge({ kind: "search", rawInput: { pattern: "TOKEN" }, locations: [{ path: "C:/Users/me/.ssh" }] }, { cwd, readOnly: "strict" }) ?? "", /secret/);
  assert.equal(judge({ kind: "read", rawInput: { path: "C:/code/web-app/src/app.js" } }, { cwd, readOnly: "strict" }), null);
  assert.equal(judge({ kind: "read", rawInput: { path: "C:/code/web-app/.env.example" } }, { cwd, readOnly: true }), null, "a run on its own checkout");
  // in Kepler's checkout, data/ by its relative path — from a read and from the shell
  const root = path.resolve(".");
  assert.match(judge({ kind: "read", rawInput: { path: "data/config.json" } }, { cwd: root, readOnly: "strict" }) ?? "", /secret/);
  assert.match(judge({ kind: "execute", rawInput: { command: "Get-Content data/config.json" } }, { cwd: root, readOnly: "strict", shell: "powershell" }) ?? "", /secret/);
});

test("the ACP client: a turn against a stand-in agent — permissions judged, text and cost read back", async () => {
  const cwd = os.tmpdir().replace(/\\/g, "/");
  const a = new AcpAgent({ key: "fake", label: "Fake", runner: "acp", command: "node", args: [`${HERE}/fake-acp-agent.mjs`], unit: "requests" }, {
    cwd, onPermission: (tc) => judge(tc, { cwd }) === null,
  });
  try {
    await a.start();
    assert.equal(a.info.agentCapabilities.loadSession, true);
    const sid = await a.newSession();
    assert.equal(a.requestsPerPrompt(), 0.33);
    const seen = [];
    a.onUpdate = (u) => seen.push(u.sessionUpdate);
    const r = await a.prompt(sid, "go");
    assert.equal(r.stopReason, "end_turn");
    assert.equal(r.text, "push:n write:n read:y");
    assert.deepEqual(tokensOf(r.usage), { fresh: 450, cacheRead: 600 });
    assert.ok(seen.includes("tool_call") && seen.includes("tool_call_update"));
    // A loaded session's replayed history is no turn of its own.
    seen.length = 0;
    await a.loadSession(sid);
    assert.deepEqual(seen, []);
  } finally { a.close(); }
});

test("a turn of an agent that is stopped fails at once instead of hanging", async () => {
  const cwd = os.tmpdir().replace(/\\/g, "/");
  let asked;
  const permission = new Promise((resolve) => { asked = resolve; });
  // The agent's first permission request never gets an answer: the turn waits on it.
  const a = new AcpAgent({ key: "fake", label: "Fake", runner: "acp", command: "node", args: [`${HERE}/fake-acp-agent.mjs`], unit: "requests" }, {
    cwd, onPermission: () => { asked(); return new Promise(() => {}); },
  });
  await a.start();
  const turn = a.prompt(await a.newSession(), "go");
  await permission;
  a.close(); // new settings, say
  await assert.rejects(turn, /was stopped/);
});

test("a failed quota read keeps the last good value; only one never read shows the error", async () => {
  const { afterRead } = await import("../../assistant/agents/quota.js");
  const good = afterRead(null, { value: { percentUsed: 27 } }, 1);
  assert.deepEqual(good, { at: 1, value: { percentUsed: 27 } });
  assert.deepEqual(afterRead(good, { error: "plan usage: HTTP 429" }, 2), { at: 2, value: { percentUsed: 27 }, failed: "plan usage: HTTP 429" });
  assert.deepEqual(afterRead(null, { error: "plan usage: HTTP 429" }, 3), { at: 3, error: "plan usage: HTTP 429" });
  assert.deepEqual(afterRead({ at: 2, value: { percentUsed: 27 }, failed: "x" }, { value: { percentUsed: 28 } }, 4), { at: 4, value: { percentUsed: 28 } });
});
