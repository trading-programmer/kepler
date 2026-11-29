// assistant/agents/mcp.js — the MCP servers an agent over ACP gets: Kepler's knowledge server and the user-scope
// servers of Claude Code (~/.claude.json), so a session or a run has the same tools whichever agent it runs on, plus a run's
// own (the tester's browser). ACP passes only http/sse servers per session (Copilot rejects stdio
// ones there), so stdio servers go into a config file named on the agent's command line — they
// carry no secrets (they read their keys at runtime); http servers, whose headers may hold keys,
// stay in memory and go with session/new.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MCP_NAME, mcpWanted } from "../../core/setup.js";

const DIR = path.resolve("data", "agents");
const KNOWLEDGE_SERVER = fileURLToPath(new URL("../../mcp/knowledge-server.mjs", import.meta.url));

// Kepler's own knowledge server, as the setup registers it: an agent gets it whether or not Claude Code is installed
// (a Copilot-only machine has no ~/.claude.json); the owner's registration, where there is one, wins.
const knowledgeServer = () => ({ [MCP_NAME]: { type: "stdio", ...mcpWanted({ server: KNOWLEDGE_SERVER, port: Number(process.env.PORT || 8081) }) } });

// Where Claude Code keeps it: $CLAUDE_CONFIG_DIR when set (a test points it at an empty folder), else the home folder.
function userServers() {
  const file = path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), ".claude.json");
  if (!fs.existsSync(file)) return {};
  return JSON.parse(fs.readFileSync(file, "utf8")).mcpServers ?? {};
}

// { stdioFile, http, names }: the file for the agent's MCP flag (null without stdio servers), the
// session/new mcpServers list, and every server's name (Copilot's --available-tools names them).
export function mcpFor(extra = null) {
  const all = { ...knowledgeServer(), ...userServers(), ...(extra ?? {}) };
  const stdio = {}, http = [];
  for (const [name, s] of Object.entries(all)) {
    const type = s.type ?? (s.url ? "http" : "stdio");
    if (type === "stdio") {
      if (Object.keys(s.env ?? {}).length) throw new Error(`MCP server "${name}": env values would land in a file — not supported`);
      stdio[name] = { type: "local", command: s.command, args: s.args ?? [], tools: ["*"] };
    } else {
      http.push({ type, name, url: s.url, headers: Object.entries(s.headers ?? {}).map(([n, value]) => ({ name: n, value })) });
    }
  }
  const names = Object.keys(all);
  if (!Object.keys(stdio).length) return { stdioFile: null, http, names };
  const body = JSON.stringify({ mcpServers: stdio }, null, 2);
  fs.mkdirSync(DIR, { recursive: true });
  const stdioFile = path.join(DIR, `mcp-${crypto.createHash("sha1").update(body).digest("hex").slice(0, 12)}.json`).replace(/\\/g, "/");
  if (!fs.existsSync(stdioFile)) fs.writeFileSync(stdioFile, body);
  return { stdioFile, http, names };
}
