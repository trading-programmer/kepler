// assistant/runs.js — the one-shot agent runs Kepler starts: a deep research, a fact check, a watchdog round. Each is
// one prompt in the repo (or the home folder), on an agent (assistant/agents): Claude through the Agent SDK, any other
// agent over ACP. Kepler reads the result back (the last result event: a verdict at its end) and acts on it; nothing
// here talks to the owner. Bookkeeping in session_runs / session_run_events.
//
// Safety: every shell call goes through the delegate guard (scripts/delegate-guard.mjs) — the
// SDK's PreToolUse hook on Claude, the fence's permission answers on ACP (assistant/agents/fence.js).
//
// A run names no agent: it is background work's, on llm.backgroundProvider (core/providers.js) — Claude, or Copilot.

import { query } from "@anthropic-ai/claude-agent-sdk";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { insertSessionRun, updateSessionRun, getSessionRun, addRunEvent, readSessionRuns } from "../core/db.js";
import { getConfig } from "../core/config.js";
import { guard, writesThroughMcp, secretPathIn } from "../scripts/delegate-guard.mjs";
import { holdForReserve, refusalOf, noteRefusal, noteSpend, noteRequests, byOwner } from "./claudeReserve.js";
import { claudeEnv, chatModel } from "../core/llm.js";
import { backgroundProvider, copilotModel, modelChoice } from "../core/providers.js";

const activeRuns = new Set();
const toolRepeats = new Map(); // runId -> Map<toolSignature, count> (loop breaker)

// A run that says nothing about its task: a restart of Kepler cut it off, or the API refused it before it could begin
// (a bad key, the account's credit): no check of its facts either.
const ORPHANED = "orphaned by server restart";
const API_ERROR = "api error: ";
export const saysNothing = (run) => run?.status === "failed"
  && (run.error === ORPHANED || String(run.error ?? "").startsWith(API_ERROR));

// A turn's result message as the run records it. An API error ends the turn as a "success" whose result is the error's
// text ("Invalid API key …"): the run failed, it did not answer that.
export function resultOf(msg) {
  const apiError = msg.subtype === "success" && msg.is_error === true;
  const ok = msg.subtype === "success" && !apiError;
  return {
    status: ok ? "done" : "failed",
    error: ok ? null : apiError ? `${API_ERROR}${String(msg.result ?? "").slice(0, 300)}` : msg.subtype,
    summary: ok && "result" in msg ? String(msg.result) : `Run ended: ${apiError ? String(msg.result ?? "") : msg.subtype}`,
  };
}

function describeToolUse(name, input) {
  if (name === "Bash" || name === "PowerShell") return String(input?.description ?? input?.command ?? "").slice(0, 140);
  if (name === "Edit" || name === "Write" || name === "Read") return `${name}: ${String(input?.file_path ?? "")}`;
  return name;
}

// The repo's memory index (hard-won gotchas and conventions): Claude Code loads it only for a session of its own, not
// for a run through the SDK — point it there explicitly.
function memoryPointer(repoPath) {
  if (!repoPath) return "";
  // Claude Code's slug: every non-alphanumeric char → '-', drive letter lowercased.
  const slug = repoPath.replace(/[\\/]+$/, "").replace(/^[A-Za-z]:/, (d) => d.toLowerCase()).replace(/[^A-Za-z0-9]/g, "-");
  const p = path.join(os.homedir(), ".claude", "projects", slug, "memory", "MEMORY.md");
  if (!fs.existsSync(p)) return "";
  return `
## Repo memory

Read the repo memory index at ${p} — it lists hard-won knowledge about this repo (gotchas,
conventions, past incidents), one line per entry. Read the memory files it links only when
their hook is relevant to your task.
`;
}

// Where a run works: its repo, or the home folder for a run on none.
const cwdOf = (run) => run.repoPath || os.homedir();

// How many runs are under way.
export const runsUnderWay = () => activeRuns.size;

/**
 * Start a run: one prompt on the given agent (null: Claude). Returns { runId } at once; the run
 * goes on in the background and its result lands as the run's last "result" event. Throws when
 * runs.maxParallelRuns runs are under way (the caller tries again on its next tick).
 * limited: false — a run the owner waits for that takes none of the slots (a fact check's Help me: it
 * only reads, one at a time); it neither counts for the limit nor is held by it.
 */
// withoutNet: a run judging the knowledge net (a fact check) reads no knowledge_search/_entity — the net is what it
// checks, and each fact it read there would be recalled and queued for a check of its own.
export function startRun({ title, input, repoPath = null, workspace = "none", model = null, effort = null, maxBudgetUsd = null, mcpServers = null, env = null, agent = null, readOnly = false, mine = true, limited = true, interactive = false, withoutNet = false }) {
  const cfg = getConfig();
  // One of Copilot's own models ("copilot:<id>", from a setting that offers Copilot) runs there, whatever background work
  // runs on, and waits on the day's Copilot requests as background work on Copilot does.
  const picked = agent ? null : modelChoice(model);
  if (picked?.provider === "copilot") { agent = "copilot"; model = picked.model; }
  // On Copilot a caller's Claude model means nothing: the run takes copilot.model, as a run on Claude the main model.
  const onBackground = !agent;
  if (onBackground && backgroundProvider(cfg) === "copilot") { agent = "copilot"; model = copilotModel(cfg); }
  // A run on background work's provider waits while background work is held (the day's budget, an API pause), unless
  // the owner started it (assistant/claudeReserve.js); then its cost does not count against the budget either.
  interactive ||= byOwner();
  if (onBackground) holdForReserve(title, { interactive });
  else if (picked?.provider === "copilot") holdForReserve(title, { interactive, provider: "copilot" });
  const max = cfg.runs?.maxParallelRuns ?? 2;
  if (limited && activeRuns.size >= max) throw new Error(`run limit reached (${max} active) — wait or cancel one`);
  const runId = crypto.randomUUID();
  // An ACP agent runs its own model or its default; a Claude model name means nothing there.
  insertSessionRun({ id: runId, kind: "new", template: null, input, title: String(title ?? "").trim().slice(0, 80) || null, repoPath, workspace, model: agent ? model : model || chatModel(cfg), mine });
  addRunEvent(runId, { type: "status", summary: "Run started" });
  if (limited) activeRuns.add(runId);
  executeRun(runId, `${memoryPointer(repoPath)}\n${input}`, { maxBudgetUsd, mcpServers, env, effort, agent, readOnly, withoutNet, interactive })
    .catch((err) => {
      try {
        updateSessionRun(runId, { status: "failed", error: String(err) });
        addRunEvent(runId, { type: "error", summary: `Run failed: ${String(err).slice(0, 300)}` });
      } catch { /* db down — nothing left to record to */ }
    })
    .finally(() => { activeRuns.delete(runId); toolRepeats.delete(runId); });
  return { runId };
}

async function executeRun(runId, prompt, opts) {
  const run = getSessionRun(runId);
  updateSessionRun(runId, { status: "running" });
  const workspace = { cwd: cwdOf(run) };
  if (opts.agent) await agentRun(runId, run, prompt, workspace, opts);
  else await claudeRun(runId, run, prompt, workspace, opts);
}

const deny = (reason) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
// The MCP tools a strictly reading run may call: Kepler's own reading tools, plus what the instance lists as
// reading in cfg.runs.readingTools (patterns, * for any run of characters: "mcp__some-server__get_*"). An
// allowlist, so a tool a server adds later (a trigger, a transition, a page update) stays out until it is listed.
const OWN_READING = ["knowledge_search", "knowledge_entity", "atlas_lookup", "atlas_changes_with"].map((t) => `mcp__kepler-knowledge__${t}`);
const pattern = (p) => new RegExp("^" + String(p).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
export function strictAllows(toolName, patterns = getConfig().runs?.readingTools ?? []) {
  const name = String(toolName);
  return !name.startsWith("mcp__") || [...OWN_READING, ...patterns].some((p) => pattern(p).test(name));
}

// A strictly reading run's file tools read no file that holds secrets, as its shell reads none (the delegate guard's
// secretRead): what it read it could send on. → why not, or null.
export function secretFileTool(toolName, input = {}, cwd = null) {
  if (!["Read", "Grep", "Glob"].includes(toolName)) return null;
  const hit = secretPathIn([input.file_path, input.path, input.pattern && toolName === "Glob" ? input.pattern : null, input.glob], cwd);
  return hit ? `this run never reads a secret: ${hit} holds one — read tickets and pages with the Jira and Confluence tools` : null;
}

// The owner's Claude Code configuration in a run (their settings, hooks, ~/.claude.json servers, claude.ai connectors,
// auto memory) as in a session: off with sessions.userConfig false — a demo instance, a shared screen.
export function runSettings(cfg = getConfig()) {
  if (cfg.sessions?.userConfig !== false) return { settingSources: ["user", "project"] };
  return { settingSources: ["project"], strictMcpConfig: true, env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } };
}

// What every run is refused, reading or not: an MCP tool that writes, and a file change outside its own folder — a
// run's canUseTool allows all, so the hook checks every run's edits. null: no objection.
const within = (file, dir) => {
  const norm = (p) => path.resolve(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const f = norm(path.resolve(dir, String(file))), d = norm(dir);
  return f === d || f.startsWith(`${d}/`);
};
export function runFence(toolName, toolInput, cwd) {
  if (writesThroughMcp(toolName)) return "no writes through MCP tools (Jenkins builds, Jira, Confluence)";
  const file = toolInput?.file_path ?? toolInput?.notebook_path;
  if (EDIT_TOOLS.has(toolName) && file && !within(file, cwd)) return `files are changed only inside the run's folder (${file})`;
  return null;
}

// Claude through the Agent SDK. settingSources loads the user's CLAUDE.md chain and MCP servers. The gates live in a PreToolUse hook, not
// canUseTool: the SDK only consults canUseTool when a call would prompt, and the owner's user
// settings allow Bash(git *) and the like — a hook runs for every call and its deny is final.
const NET_TOOLS = new Set(["knowledge_search", "knowledge_entity"].map((t) => `mcp__kepler-knowledge__${t}`));
async function claudeRun(runId, run, prompt, workspace, { maxBudgetUsd, mcpServers, env, effort, readOnly, withoutNet, interactive }) {
  const own = runSettings();
  const q = query({
    prompt,
    options: {
      cwd: workspace.cwd,
      model: run.model ?? undefined,
      effort: effort ?? undefined,
      maxBudgetUsd: maxBudgetUsd ?? undefined, // a hard cost cap per run
      permissionMode: "acceptEdits",
      mcpServers: mcpServers ?? undefined,      // a run's own servers (the tester's browser)
      env: claudeEnv({ ...(env ?? {}), ...own.env }),
      settingSources: own.settingSources,
      ...(own.strictMcpConfig && { strictMcpConfig: true }),
      hooks: {
        PreToolUse: [{
          hooks: [async (input) => {
            const toolName = input.tool_name;
            const toolInput = input.tool_input;
            // Loop breaker: the same tool with the same input for the 6th time is a stuck agent.
            const sig = `${toolName}:${JSON.stringify(toolInput ?? {}).slice(0, 2000)}`;
            const repeats = toolRepeats.get(runId) ?? new Map();
            toolRepeats.set(runId, repeats);
            const n = (repeats.get(sig) ?? 0) + 1;
            repeats.set(sig, n);
            if (n > 5) {
              if (n === 6) addRunEvent(runId, { type: "status", summary: `Loop breaker: identical ${toolName} call blocked after 5 repeats` });
              return deny(`Kepler loop breaker: this exact ${toolName} call has been issued ${n} times. Repeating it will not change the outcome — stop, state what you actually know, and take a different approach.`);
            }
            // Nothing in the background: a run ends with its final message, and nobody waits for a task after it.
            // A run that starts a sub-agent that way says "I'll report back" and ends without an answer.
            if (toolInput?.run_in_background === true) {
              addRunEvent(runId, { type: "status", summary: `Blocked: ${toolName} in the background` });
              return deny("Nothing runs in the background here: this run ends with your final message, and nobody waits for a background task after it. Run it in the foreground, or do it yourself, and answer before you end.");
            }
            // A strictly reading run is a small one: it reads itself. Sub-agents ran out its budget, and the prompt
            // saying so was not enough.
            if (readOnly === "strict" && (toolName === "Agent" || toolName === "Task")) {
              addRunEvent(runId, { type: "status", summary: `Blocked: ${toolName} in a reading run` });
              return deny("No sub-agents in this run: read it yourself, a few direct reads — a sub-agent spends the same small budget, and this run must answer before it is spent.");
            }
            if (withoutNet && NET_TOOLS.has(toolName)) {
              addRunEvent(runId, { type: "status", summary: `Blocked: ${toolName} in a run that judges the net` });
              return deny("This run judges the knowledge net, so the net is no source for it: read the code, the docs, the tickets.");
            }
            // A strictly reading run (on the owner's own checkouts) writes no file at all.
            if (readOnly === "strict" && (EDIT_TOOLS.has(toolName) || !strictAllows(toolName))) {
              addRunEvent(runId, { type: "status", summary: `Blocked by the fence: ${toolName} in a reading run` });
              return deny("Blocked by Kepler's delegate guard: this run only reads — no file is written or edited, and only reading MCP tools are allowed.");
            }
            const secret = readOnly === "strict" ? secretFileTool(toolName, toolInput, workspace.cwd) : null;
            if (secret) {
              addRunEvent(runId, { type: "status", summary: `Blocked by the fence: ${secret}` });
              return deny(`Blocked by Kepler's delegate guard: ${secret}.`);
            }
            const fenced = runFence(toolName, toolInput, workspace.cwd ?? process.cwd());
            if (fenced) {
              addRunEvent(runId, { type: "status", summary: `Blocked by the fence: ${fenced}` });
              return deny(`Blocked by Kepler's delegate guard: ${fenced}.`);
            }
            if (toolName === "Bash" || toolName === "PowerShell") {
              const why = guard(String(toolInput?.command ?? ""), null, { readOnly, shell: toolName === "PowerShell" ? "powershell" : "bash", cwd: workspace.cwd });
              if (why) {
                addRunEvent(runId, { type: "status", summary: `Blocked by the fence: ${why}` });
                return deny(`Blocked by Kepler's delegate guard: ${why}.`);
              }
            }
            return {}; // no opinion — normal permission flow continues
          }],
        }],
      },
      // Headless: every call that would prompt is allowed (the hook above has judged it).
      canUseTool: async (_toolName, input) => ({ behavior: "allow", updatedInput: input }),
    },
  });

  // A result does not always end the stream (background Bash tasks re-trigger turns): a later
  // assistant message re-opens the run, the end of the stream settles it.
  let finished = false;
  let counted = 0; // total_cost_usd is the query's running total: only what is new counts against the budget
  try {
    for await (const msg of q) {
      const refused = refusalOf(msg);
      if (refused) noteRefusal(refused, `run ${runId}`);
      if (msg.type === "system" && msg.subtype === "init") {
        updateSessionRun(runId, { sessionId: msg.session_id });
        // A server that failed to start leaves the run without its tools: said, for whoever judges its outcome (a round
        // could otherwise call a system "blind" when only its MCP server had not started).
        const down = (msg.mcp_servers ?? []).filter((s) => s.status === "failed").map((s) => s.name);
        if (down.length) addRunEvent(runId, { type: "mcp_down", summary: `MCP servers that did not start: ${down.join(", ")}`, data: { servers: down } });
      } else if (msg.type === "assistant") {
        if (finished) { finished = false; updateSessionRun(runId, { status: "running" }); }
        for (const block of msg.message.content ?? []) {
          if (block.type === "text" && block.text?.trim()) addRunEvent(runId, { type: "orchestrator_text", summary: block.text.slice(0, 4000) });
          else if (block.type === "tool_use") addRunEvent(runId, { type: "tool_use", summary: describeToolUse(block.name, block.input), data: { tool: block.name } });
        }
      } else if (msg.type === "result") {
        finished = true;
        const { status, error, summary } = resultOf(msg);
        const u = msg.usage ?? {};
        if (!interactive && msg.total_cost_usd > counted) { noteSpend(msg.total_cost_usd - counted); counted = msg.total_cost_usd; }
        updateSessionRun(runId, {
          status, costUsd: msg.total_cost_usd,
          // Fresh = what the run added (input, output, cache writes); cache reads apart.
          freshTokens: (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
          cacheReadTokens: u.cache_read_input_tokens ?? 0, error,
        });
        // In full: the review steps parse their verdict from the end of it.
        addRunEvent(runId, {
          type: "result", summary,
          data: { costUsd: msg.total_cost_usd, durationMs: msg.duration_ms, turns: msg.num_turns },
        });
      }
    }
  } catch (err) {
    if (finished) addRunEvent(runId, { type: "status", summary: `Late error after completion ignored: ${String(err).slice(0, 200)}` });
    else {
      updateSessionRun(runId, { status: "failed", error: String(err) });
      addRunEvent(runId, { type: "error", summary: String(err) });
    }
  } finally {
    // The stream ended without a result (seen after an interrupt): the run must not stay 'running'.
    if (!finished) {
      const current = getSessionRun(runId);
      if (current && !["done", "failed", "cancelled"].includes(current.status)) {
        updateSessionRun(runId, { status: "failed", error: "run ended without a result" });
        addRunEvent(runId, { type: "result", summary: "Run ended without a result" });
      }
    }
  }
}

// An agent over ACP (assistant/agents): one session, one prompt, the agent's message as the result.
// Its tool calls are judged by the fence (assistant/agents/fence.js).
// Claude's PreToolUse loop breaker and maxBudgetUsd have no ACP equivalent. What bounds a run here: the bill is per
// prompt (at most three, the fence's two follow-ups included), whatever the agent calls in between, and the wall clock —
// a turn still going after ACP_RUN_MS is cancelled.
const ACP_RUN_MS = 30 * 60_000;
async function agentRun(runId, run, text, workspace, { effort, mcpServers, env, agent: key, readOnly, withoutNet, interactive }) {
  const { agent } = await import("./agents/index.js");
  const { AcpAgent, tokensOf } = await import("./agents/acp.js");
  const { judge } = await import("./agents/fence.js");
  const { mcpFor } = await import("./agents/mcp.js");
  const { copilotRunIsolation } = await import("../core/acpLlm.js");
  let a = null;
  const blocked = [];
  try {
    const spec = agent(key), mcp = mcpFor(mcpServers);
    // Copilot as Kepler's own calls are (core/acpLlm.js): its own home and no instruction files; a reading run sees
    // Copilot's reading built-ins, its shell and its MCP servers — every shell command asked for and judged below.
    const iso = key === "copilot" ? copilotRunIsolation({ readOnly: !!readOnly, mcpNames: mcp.names }) : null;
    a = new AcpAgent(iso ? { ...spec, args: [...spec.args, ...iso.args] } : spec, {
      cwd: workspace.cwd, model: run.model, effort, env: iso ? { ...(env ?? {}), ...iso.env } : env, mcp,
      onPermission: (tc) => {
        // As the hook does on Claude: a run that judges the knowledge net does not read it (ACP names an MCP tool "server-tool").
        const net = withoutNet && /knowledge_(search|entity)$/.test(String(tc.title ?? tc.rawInput?.tool ?? ""));
        const why = net ? "this run judges the knowledge net, so the net is no source for it" : judge(tc, { cwd: workspace.cwd, readOnly });
        if (why) {
          addRunEvent(runId, { type: "status", summary: `Blocked by the fence: ${why}` });
          blocked.push({ what: tc.rawInput?.command ?? tc.title ?? tc.kind, why });
        }
        return !why;
      },
      onUpdate: (u) => {
        if (u.sessionUpdate === "tool_call") addRunEvent(runId, { type: "tool_use", summary: String(u.title ?? u.kind).slice(0, 300), data: { tool: u.kind } });
      },
    });
    await a.start();
    const sessionId = await a.newSession();
    updateSessionRun(runId, { sessionId });
    addRunEvent(runId, { type: "status", summary: `${a.agent.label}${run.model ? ` (${run.model})` : ""} in ${workspace.cwd}` });
    const timer = setTimeout(() => {
      addRunEvent(runId, { type: "status", summary: `Cancelled: still going after ${ACP_RUN_MS / 60_000} min` });
      a.cancel(sessionId);
    }, ACP_RUN_MS);
    timer.unref?.();
    try {
      let r = await a.prompt(sessionId, text);
      let prompts = 1, t = tokensOf(r.usage), said = r.text;
      // ACP's reject carries no reason: an agent refused a call may end its turn without its result
      // (a review without its verdict). Kepler tells it what was refused and why, at most twice.
      for (let i = 0; i < 2 && blocked.length && r.stopReason === "end_turn"; i++) {
        const lines = blocked.splice(0).map((b) => `- ${String(b.what).slice(0, 300)}\n  refused: ${b.why}`).join("\n");
        r = await a.prompt(sessionId, `Kepler's fence refused these calls in your last turn:\n${lines}\nFinish your task within the rules and end with the result it asks for.`);
        prompts++;
        const more = tokensOf(r.usage);
        t = { fresh: t.fresh + more.fresh, cacheRead: t.cacheRead + more.cacheRead };
        if (r.text.trim()) said = r.text;
      }
      const ok = r.stopReason === "end_turn";
      const requests = a.agent.unit === "requests" ? prompts * a.requestsPerPrompt() : null;
      // Background work's premium requests count against the day's cap (assistant/claudeReserve.js), as a Claude run's cost.
      if (!interactive && requests) noteRequests(requests);
      updateSessionRun(runId, {
        status: ok ? "done" : "failed", freshTokens: t.fresh, cacheReadTokens: t.cacheRead,
        requests, error: ok ? null : `stopped: ${r.stopReason}`,
      });
      // In full: the review steps parse their verdict from the end of it.
      addRunEvent(runId, { type: "result", summary: ok ? said : `Run ended: ${r.stopReason}`, data: { agent: key } });
    } finally { clearTimeout(timer); }
  } catch (err) {
    updateSessionRun(runId, { status: "failed", error: String(err.message ?? err) });
    addRunEvent(runId, { type: "error", summary: String(err.message ?? err).slice(0, 1000) });
  } finally {
    a?.close();
  }
}

// At boot: runs left 'running' by a crash or restart can never finish (their agent died with the
// process); whoever follows them would wait forever. Called from server boot, not at import
// (scripts import this module too and must not fail a live server's runs).
export function reconcileOrphanedRuns() {
  try {
    const stale = readSessionRuns(100).filter((r) => ["queued", "running"].includes(r.status));
    for (const r of stale) {
      updateSessionRun(r.id, { status: "failed", error: ORPHANED });
      addRunEvent(r.id, { type: "error", summary: "Run orphaned by server restart" });
    }
    if (stale.length) console.log(`[runs] reconciled ${stale.length} orphaned run(s) on startup`);
  } catch (e) {
    console.warn("[runs] startup reconciliation failed:", e.message);
  }
}
