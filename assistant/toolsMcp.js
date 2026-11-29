// assistant/toolsMcp.js — Kepler's chat tools (assistant/tools) over Streamable HTTP MCP, for a chat turn on GitHub
// Copilot (core/acpLlm.js): an in-process SDK server does not cross ACP, so Copilot reaches the same tools by URL on
// Kepler's own HTTP server. Served here, in Kepler's process, so a call shares the turn's state (tools/turn.js).
//
// Three endpoints in one path, told apart by their bearer token (made per process, never written or logged): owner
// (the owner's channels: every tool), ownerRead (an owner turn that must not act: no outward tools) and core (a
// colleague: the core set). Loopback only. A call is served only while a chat turn of the token's kind is in flight
// and names one of that turn's tools — chat turns are serialized (chatAgent.js), so the turn in flight is the caller's.
import crypto from "node:crypto";
import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { LOOPBACK } from "../core/access.js";
import { channelTools, executeAgentTool, OUTWARD_TOOLS } from "./tools/index.js";
import { turn } from "./tools/turn.js";

export const TOOL_SCOPES = ["owner", "ownerRead", "core"];
const PATH = "/mcp/tools";
const TOKENS = Object.fromEntries(TOOL_SCOPES.map((s) => [s, crypto.randomBytes(24).toString("hex")]));
let port = null;

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest();
function scopeOf(authorization) {
  const got = sha256(authorization ?? "");
  return TOOL_SCOPES.find((s) => crypto.timingSafeEqual(got, sha256(`Bearer ${TOKENS[s]}`))) ?? null;
}

// The scope a chat turn's tools come from: the owner's channels, minus what acts outside on a read-only turn; everyone
// else the core set (which has nothing outward).
export const toolScopeOf = ({ forOwner, readOnly }) => (forOwner ? (readOnly ? "ownerRead" : "owner") : "core");

export function scopeTools(scope) {
  if (scope === "core") return channelTools({ isDashboard: false });
  if (scope === "owner") return channelTools({ isDashboard: true });
  if (scope === "ownerRead") return channelTools({ isDashboard: true }).filter((t) => !OUTWARD_TOOLS.has(t.name));
  throw new Error(`no tool scope "${scope}" (scopes: ${TOOL_SCOPES.join(", ")})`);
}

const refused = (text) => ({ content: [{ type: "text", text }], isError: true });

function buildServer(scope) {
  const server = new McpServer({ name: "kepler", version: "1.0.0" });
  // The core set answers colleagues: repo tools stay on work repos (as the SDK servers, tools/index.js).
  const opts = { workReposOnly: scope === "core" };
  for (const t of scopeTools(scope)) {
    server.registerTool(t.name, { description: t.description, inputSchema: t.schema }, async (args) => {
      if (turn.scope !== scope) return refused(`No ${scope} chat turn is in flight: Kepler's tools answer only during one.`);
      if (!turn.tools?.has(t.name)) return refused(`${t.name} is not one of this turn's tools.`);
      const r = await executeAgentTool({ name: t.name, args }, opts);
      return { content: [{ type: "text", text: typeof r === "string" ? r : JSON.stringify(r) }] };
    });
  }
  return server;
}

// Stateless as the hub servers (mcp/hub/serve.mjs): each request its own server and transport, JSON answers.
async function handle(req, res) {
  if (!LOOPBACK.has(req.socket.remoteAddress)) return void res.status(403).end();
  const scope = scopeOf(req.headers.authorization);
  if (!scope) return void res.status(401).end();
  const server = buildServer(scope);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => { void transport.close(); void server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error(`[tools-mcp] request failed: ${e.message}`);
    if (!res.headersSent) res.status(500).end();
  }
}

// On Kepler's HTTP server (app.js), before its own body parser: a tool call's arguments may be larger than 256 kB.
export function serveToolsMcp(app, onPort) {
  port = onPort;
  app.post(PATH, express.json({ limit: "4mb" }), handle);
  // No stream for the server to open (GET), no session to end (DELETE).
  app.all(PATH, (req, res) => res.set("Allow", "POST").status(405).end());
}

// The endpoint as an ACP session's MCP server (named "kepler", as the SDK server on Claude).
export function toolsMcpServer(scope) {
  if (!TOKENS[scope]) throw new Error(`no tool scope "${scope}" (scopes: ${TOOL_SCOPES.join(", ")})`);
  if (!port) throw new Error("Kepler's tool endpoint is not served: serveToolsMcp(app, port) runs when Kepler's HTTP server starts");
  return { type: "http", name: "kepler", url: `http://127.0.0.1:${port}${PATH}`, headers: [{ name: "Authorization", value: `Bearer ${TOKENS[scope]}` }] };
}
