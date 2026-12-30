// node mcp/hub/serve.mjs <name> — one of Kepler's built-in MCP servers (index.mjs). Over stdio as Claude Code starts a
// server — one process per session — or, with MCP_HTTP_PORT set, one process for all over Streamable HTTP on 127.0.0.1
// (assistant/mcpHub.js runs them so): each request its own server and transport (stateless — the tools hold no session
// state), JSON answers, and a bearer token (MCP_HTTP_TOKEN) the only key — the tools act with the owner's credentials,
// so no other process on the machine may call them unasked. /mcp has every tool, /mcp/read only those that read (other
// people's chat turns and evals: chatAgent.js).
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SERVERS } from "./index.mjs";

const name = process.argv[2];
if (!SERVERS[name]) throw new Error(`No MCP server '${name}' (known: ${Object.keys(SERVERS).join(", ")})`);
const { build } = SERVERS[name].run ? {} : await SERVERS[name].load();

const port = Number(process.env.MCP_HTTP_PORT ?? 0);
if (!build) {
  await SERVERS[name].run();
} else if (!port) {
  await build().connect(new StdioServerTransport());
} else {
  const token = process.env.MCP_HTTP_TOKEN;
  if (!token) throw new Error("MCP_HTTP_PORT is set but MCP_HTTP_TOKEN is not: an HTTP server takes no call without its token");
  const want = Buffer.from(`Bearer ${token}`);
  const authorized = (req) => {
    const got = Buffer.from(req.headers.authorization ?? "");
    return got.length === want.length && timingSafeEqual(got, want);
  };
  const http = createServer(async (req, res) => {
    if (!authorized(req)) return void res.writeHead(401).end();
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (path !== "/mcp" && path !== "/mcp/read") return void res.writeHead(404).end();
    // Stateless: no stream for the server to open (GET), no session to end (DELETE).
    if (req.method !== "POST") return void res.writeHead(405, { Allow: "POST" }).end();
    const server = build({ readOnly: path === "/mcp/read" });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (e) {
      console.error(`request failed: ${e instanceof Error ? e.message : e}`);
      if (!res.headersSent) res.writeHead(500).end();
    }
  });
  await new Promise((ok, fail) => {
    http.once("error", fail);
    http.listen(port, "127.0.0.1", () => ok());
  });
  // It lives as long as whoever started it: on Windows a child outlives its parent, and a server Kepler left behind would
  // hold its port against the one its next start brings. Kepler's end closes the pipe on stdin.
  process.stdin.on("end", () => process.exit(0));
  process.stdin.resume();
  console.error(`listening on 127.0.0.1:${port}`);
}
