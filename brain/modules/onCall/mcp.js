// brain/modules/onCall/mcp.js — the watcher's hands, without an LLM: the MCP servers of the owner's Claude setup
// (user scope, ~/.claude.json mcpServers — the servers Kepler's runs see too), of which only the tools the owner lists
// as reading (Settings › Agents & Sessions › Runs › Reading tools; assistant/runs.js strictAllows), and the reading tools of the
// active Kepler plugins (a plugin's tools that do not act outside Kepler).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { strictAllows } from "../../../assistant/runs.js";
import { contributions, getPlugin } from "../../../core/plugins.js";

const CALL_TIMEOUT_MS = 90_000;
const SAMPLE_TIMEOUT_MS = 30_000;
const SAMPLE_CHARS = 1500;
const SAMPLED_TOOLS = 10;
// The plugins whose tools can show the state of a system; media, chat or calendar tools have nothing to watch.
const WATCHABLE_CATEGORIES = new Set(["work", "code", "system"]);

function serverDefs() {
  const file = path.join(os.homedir(), ".claude.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).mcpServers ?? {} : {};
}

// The reading tools of the active plugins: not outward, not the watchdog's own, of a plugin that looks at work, code
// or systems. required: the arguments a call cannot leave out.
export function pluginReadingTools() {
  return contributions("tools")
    .filter((t) => !t.outward && t.plugin !== "watchdog" && WATCHABLE_CATEGORIES.has(getPlugin(t.plugin)?.manifest.category) && t.condition())
    .map((t) => ({
      name: t.name, plugin: t.plugin, handler: t.handler, description: String(t.description ?? "").slice(0, 300),
      required: Object.entries(t.schema ?? {}).filter(([, z]) => !z?.isOptional?.()).map(([k]) => k),
    }));
}

const withTimeout = (p, ms, what) => {
  let timer;
  return Promise.race([p, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: no answer within ${ms / 1000} s`)), ms); })])
    .finally(() => clearTimeout(timer));
};

// What the survey can build a plan from: per MCP server the reading tools (or why the server did not answer), the
// MCP tools not listed as reading (names only: the owner may allow them), and the plugins' reading tools — with a
// sample answer of each that needs no arguments, so the survey sees the answer's shape it cannot try itself.
export async function readingToolsOnThisMachine(session) {
  const mcp = {}, unlisted = {};
  for (const name of Object.keys(serverDefs())) {
    try {
      const tools = (await (await session.client(name)).listTools()).tools ?? [];
      const allowed = tools.filter((t) => strictAllows(`mcp__${name}__${t.name}`));
      if (allowed.length) mcp[name] = allowed.map((t) => ({ name: t.name, description: String(t.description ?? "").slice(0, 300) }));
      const others = tools.filter((t) => !strictAllows(`mcp__${name}__${t.name}`)).map((t) => t.name);
      if (others.length) unlisted[name] = others;
    } catch (e) {
      mcp[name] = { error: String(e.message).slice(0, 200) };
    }
  }
  const plugin = [];
  let sampled = 0;
  for (const t of pluginReadingTools()) {
    const entry = { name: t.name, plugin: t.plugin, description: t.description, required: t.required };
    if (!t.required.length && sampled++ < SAMPLED_TOOLS) {
      try {
        const answer = await withTimeout(Promise.resolve(t.handler({}, {})), SAMPLE_TIMEOUT_MS, t.name);
        entry.sample = (typeof answer === "string" ? answer : JSON.stringify(answer)).slice(0, SAMPLE_CHARS);
      } catch (e) {
        entry.sampleError = String(e.message).slice(0, 200);
      }
    }
    plugin.push(entry);
  }
  return { mcp, unlisted, plugin };
}

const parsed = (text) => { try { return JSON.parse(text); } catch { return text; } };

// One pass's connections: opened on first use, all closed at its end (no server process outlives a pass).
export function openSession() {
  const clients = new Map();
  const client = async (name) => {
    if (clients.has(name)) return clients.get(name);
    const def = serverDefs()[name];
    if (!def) throw new Error(`no MCP server "${name}" on this machine`);
    const transport = def.type === "http" || def.url
      ? new StreamableHTTPClientTransport(new URL(def.url), { requestInit: { headers: def.headers ?? {} } })
      : new StdioClientTransport({ command: def.command, args: def.args ?? [], env: { ...process.env, ...(def.env ?? {}) }, stderr: "ignore" });
    const c = new Client({ name: "kepler-watchdog", version: "1.0.0" });
    await c.connect(transport);
    clients.set(name, c);
    return c;
  };
  return {
    client,
    async call(server, tool, args = {}) {
      if (!strictAllows(`mcp__${server}__${tool}`)) throw new Error(`mcp__${server}__${tool} is no reading tool here (Settings › Agents & Sessions › Runs › Reading tools)`);
      const r = await (await client(server)).callTool({ name: tool, arguments: args }, undefined, { timeout: CALL_TIMEOUT_MS });
      const text = (r.content ?? []).filter((x) => x.type === "text").map((x) => x.text).join("\n");
      if (r.isError) throw new Error(text.slice(0, 300) || "the tool reported an error");
      return parsed(text);
    },
    async plugin(tool, args = {}) {
      const t = pluginReadingTools().find((x) => x.name === tool);
      if (!t) throw new Error(`no reading tool "${tool}" in the active plugins`);
      const answer = await withTimeout(Promise.resolve(t.handler(args, {})), CALL_TIMEOUT_MS, tool);
      return typeof answer === "string" ? parsed(answer) : answer;
    },
    async close() {
      for (const c of clients.values()) await c.close().catch(() => {});
      clients.clear();
    },
  };
}
