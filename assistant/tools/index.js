// assistant/tools/index.js — the chat brain's tools: the registry (Kepler's own modules plus every active plugin's),
// the SDK tools and MCP servers per channel (the owner's channels, everyone else's), and the call wrapper that logs,
// records and collects every call of a turn.

import { tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { withTurn } from "./turn.js";
import { insertToolCall } from "../../core/db.js";
import { contributions } from "../../core/plugins.js";
import knowledgeTools from "./knowledge.js";
import assistantTools from "./assistant.js";
import reposTools from "./repos.js";
import backlogTools from "./backlog.js";
import sessionsTools from "./sessions.js";
import picturesTools from "./pictures.js";
import phoneTools from "./phone.js";
import talkTools from "./talk.js";
import webTools from "./web.js";
import keplersTools from "./keplers.js";
import oneTools from "./one.js";
import playingTools from "./playing.js";
import orbitTools from "./orbit.js";

// Kepler's own tools. A plugin's come from its activate(ctx) (core/pluginContext.js tool()).
const BUILTIN_TOOLS = [
  ...knowledgeTools,
  ...assistantTools,
  ...reposTools,
  ...backlogTools,
  ...sessionsTools,
  ...picturesTools,
  ...phoneTools,
  ...talkTools,
  ...webTools,
  ...keplersTools,
  ...oneTools,
  ...playingTools,
  ...orbitTools,
];

// Tools that do something: send, create, trigger, play, write the knowledge base, change what is set here. A read-only turn
// (ctx.readOnly) gets a server without them: the SDK lists in-process tools even when disallowed, so they must not be
// registered. A plugin marks its own with `outward: true`; they join this set when the registry is built.
export const OUTWARD_TOOLS = new Set([
  "sessionAssign", "sessionAnswer", "sessionStop", "sessionAsk", "sessionTell", "sessionConnect", "respondToOffer", "recordInsight", "errand",
  "addBacklogItem", "updateBacklogItem", "setAway", "talkMode", "drawSketch", "pausePlaying", "orbitOpen", "orbitWidget",
  // keplerAsk only reads, but not here: a question that came from another Kepler is not passed on to a third, or back.
  "keplerAsk", "keplerTell", "keplerDo",
]);

// Built on first use: plugins are activated at start, before the first turn, and a module imported during their
// activation must not freeze the list without them.
let _registry = null;
let _toolHandlers = null;
export function toolRegistry() {
  if (_registry) return _registry;
  const fromPlugins = contributions("tools");
  for (const t of fromPlugins) if (t.outward) OUTWARD_TOOLS.add(t.name);
  const all = [...BUILTIN_TOOLS, ...fromPlugins];
  const seen = new Set();
  for (const t of all) {
    if (seen.has(t.name)) throw new Error(`Two chat tools are named ${t.name}${t.plugin ? ` (plugin ${t.plugin})` : ""}`);
    seen.add(t.name);
  }
  _registry = all;
  _toolHandlers = new Map(all.map((t) => [t.name, t.handler]));
  return _registry;
}

let _toolCallHook = null;
export function setToolCallHook(fn) { _toolCallHook = fn; }

// Told of every tool that has run: fn({ name, seen }), seen: it worked, and the owner sees for themselves what it did
// (core/pluginContext.js tool()). → stop listening.
const _doneListeners = new Set();
export function onToolDone(fn) { _doneListeners.add(fn); return () => _doneListeners.delete(fn); }
const toolDone = (name, args, worked) => {
  const seen = worked && !!toolRegistry().find((t) => t.name === name)?.seen?.(args ?? {});
  for (const fn of _doneListeners) fn({ name, seen });
};

let _toolDetails = [];
export function resetToolDetails() { _toolDetails = []; }
export function getToolDetails() { return _toolDetails; }

// opts are channel options passed through to the handler ({ workReposOnly }); record: false keeps the call out of the
// turn's toolDetails (the owner session's calls: a turn of askKepler may run meanwhile, and the session shows its own).
export async function executeAgentTool(call, opts) {
  const { name, args } = call;
  console.log(`[kepler] Agent tool call: ${name}`, args);
  if (_toolCallHook) try { _toolCallHook(name, args); } catch {}
  const t0 = Date.now();
  try {
    toolRegistry();
    const handler = _toolHandlers.get(name);
    if (!handler) return 'Tool not supported.';
    const result = await handler(args, opts);
    const durationMs = Date.now() - t0;
    insertToolCall({ toolName: name, durationMs, success: true });
    toolDone(name, args, true);
    if (opts?.record !== false) _toolDetails.push({ name, input: args, output: typeof result === 'string' ? result.slice(0, 300) : JSON.stringify(result).slice(0, 300), durationMs });
    return result;
  } catch (e) {
    const durationMs = Date.now() - t0;
    insertToolCall({ toolName: name, durationMs, success: false, error: e.message });
    toolDone(name, args, false);
    if (opts?.record !== false) _toolDetails.push({ name, input: args, output: 'Error: ' + e.message, durationMs, error: true });
    return 'Error: ' + e.message;
  }
}

// The owner's channels (the orbit's chat, voice) get every tool; Kepler uses one only when it needs it. Everyone
// else (a colleague in Teams) gets the core set: no ownerOnly tools and nothing outward, since a colleague could
// otherwise act through the owner's tokens with only a confirmation word the model sets itself. sessionOnly tools work
// only inside the owner session's turns (ownerSession: true).
export function channelTools({ isDashboard = false, ownerSession = false } = {}) {
  return toolRegistry().filter(t =>
    t.condition() &&
    !t.frontDeskOnly &&
    (!t.sessionOnly || ownerSession) &&
    (!t.dashboardOnly || isDashboard) &&
    (!t.ownerOnly || isDashboard) &&
    (!OUTWARD_TOOLS.has(t.name) || isDashboard)
  );
}

function buildSdkTools({ isDashboard = false } = {}) {
  // The core set answers colleagues: repo tools stay on work repos.
  const toolOpts = { workReposOnly: !isDashboard };
  return channelTools({ isDashboard })
    .map(t => tool(
      t.name,
      t.description,
      t.schema,
      // Via executeAgentTool so SDK calls are logged, recorded and returned as toolDetails.
      async (args) => ({ content: [{ type: 'text', text: await executeAgentTool({ name: t.name, args }, toolOpts) }] })
    ));
}

// The SDK tools and MCP servers per channel, built once on first use.
let _sdk = null;
function sdk() {
  if (_sdk) return _sdk;
  const core = buildSdkTools({ isDashboard: false });
  const dash = buildSdkTools({ isDashboard: true });
  _sdk = {
    core,
    dash,
    coreServer: createSdkMcpServer({ name: "kepler", version: "1.0.0", tools: core }),
    dashServer: createSdkMcpServer({ name: "kepler", version: "1.0.0", tools: dash }),
  };
  console.log(`[kepler] ${core.length} core + ${dash.length} owner MCP tools registered`);
  return _sdk;
}
export const coreTools = () => sdk().core;
export const dashTools = () => sdk().dash;
export const coreMcpServer = () => sdk().coreServer;
export const dashMcpServer = () => sdk().dashServer;

// The front desk (assistant/assistantConversation.js): the fast model that answers the owner first has the tools marked
// fastLane — quick to call and to judge (a lookup, the calendar, a timer, the music) — and handOver, never the rest.
export const frontDeskTools = () => toolRegistry().filter((t) => t.condition() && (t.fastLane || t.frontDeskOnly));
export function frontDeskMcpServer() {
  return createSdkMcpServer({
    name: "kepler", version: "1.0.0",
    tools: frontDeskTools().map((t) => tool(t.name, t.description, t.schema,
      async (args) => ({ content: [{ type: "text", text: await executeAgentTool({ name: t.name, args }, { workReposOnly: false }) }] }))),
  });
}

// The owner's assistant session (assistant/ownerSession.js): every tool of the owner's channels, each call as the owner's
// own turn (withTurn) — outside askKepler's mutex, so the shared turn a colleague's chat may hold stays untouched.
// question(): what the session works on now, for the tools that judge relevance against it; origin(): where the owner gave
// it that, for the work a call sets going.
export function ownerSessionMcpServer(question = () => null, origin = () => "pc") {
  const tools = channelTools({ isDashboard: true, ownerSession: true });
  const names = new Set(tools.map((t) => t.name));
  return createSdkMcpServer({
    name: "kepler", version: "1.0.0",
    tools: tools.map((t) => tool(t.name, t.description, t.schema,
      async (args) => withTurn({ question: question(), origin: origin(), forOwner: true, scope: "owner", tools: names }, async () => (
        { content: [{ type: "text", text: await executeAgentTool({ name: t.name, args }, { workReposOnly: false, record: false }) }] })))),
  });
}

// Pooled subprocesses each need their own server instance (one transport each).
export const MCP_FACTORIES = {
  voice: () => createSdkMcpServer({ name: "kepler", version: "1.0.0", tools: dashTools() }),
  talk: () => createSdkMcpServer({ name: "kepler", version: "1.0.0", tools: dashTools() }),
  dashboard: () => createSdkMcpServer({ name: "kepler", version: "1.0.0", tools: dashTools() }),
  front: () => frontDeskMcpServer(),
  frontVoice: () => frontDeskMcpServer(),
};
