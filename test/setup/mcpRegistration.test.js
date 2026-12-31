// Kepler's knowledge server in Claude Code (core/setup.js mcpStatus, registerMcp): read from Claude Code's user config,
// changed only through its CLI — here a stand-in that records its arguments and writes the config as Claude Code would.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mcpStatus, registerMcp, copilotMcpStatus, registerCopilotMcp, unregisterMcp, MCP_NAME, stableNodePath } from "../../core/setup.js";

const node = stableNodePath(); // process.execPath on Windows; elsewhere the PATH node that is this binary

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-mcp-"));
const configFile = path.join(dir, ".claude.json");
const calls = path.join(dir, "calls.json");
const server = path.join(dir, "mcp", "knowledge-server.mjs");
const fake = path.join(dir, "claude.mjs");
fs.writeFileSync(fake, `import fs from "node:fs";
const [config, log] = [process.env.FAKE_CLAUDE_CONFIG, process.env.FAKE_CLAUDE_CALLS];
const args = process.argv.slice(2);
fs.writeFileSync(log, JSON.stringify([...(fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, "utf8")) : []), args]));
const c = fs.existsSync(config) ? JSON.parse(fs.readFileSync(config, "utf8")) : {};
c.mcpServers ??= {};
if (args[1] === "remove") delete c.mcpServers[args.at(-1)];
if (args[1] === "add") {
  const name = args[4], cut = args.indexOf("--"), env = {};
  for (let i = 5; i < cut; i += 2) { const [k, v] = args[i + 1].split("="); env[k] = v; }
  c.mcpServers[name] = { type: "stdio", command: args[cut + 1], args: args.slice(cut + 2), env };
}
fs.writeFileSync(config, JSON.stringify(c));
`);
process.env.FAKE_CLAUDE_CONFIG = configFile;
process.env.FAKE_CLAUDE_CALLS = calls;
const cli = { file: process.execPath, args: [fake] };
const logged = () => JSON.parse(fs.readFileSync(calls, "utf8"));

test("not registered: no config file, or none of ours in it", () => {
  assert.deepEqual(mcpStatus({ server, port: 8081, configFile }), { registered: false, current: false });
  fs.writeFileSync(configFile, JSON.stringify({ mcpServers: { other: { command: "x" } } }));
  assert.deepEqual(mcpStatus({ server, port: 8081, configFile }), { registered: false, current: false });
});

test("registered through the CLI for this Kepler; another port replaces it and tells the server where Kepler is", async () => {
  assert.deepEqual(await registerMcp({ server, port: 8081, cli, configFile }), { registered: true, current: true });
  assert.deepEqual(logged().at(-1), ["mcp", "add", "--scope", "user", MCP_NAME, "--", node, server]);
  assert.deepEqual(mcpStatus({ server, port: 8099, configFile }), { registered: true, current: false }, "another port is not this one");
  assert.deepEqual(await registerMcp({ server, port: 8099, cli, configFile }), { registered: true, current: true });
  assert.deepEqual(logged().slice(-2), [
    ["mcp", "remove", "--scope", "user", MCP_NAME],
    ["mcp", "add", "--scope", "user", MCP_NAME, "--", node, server, "--url", "http://127.0.0.1:8099"],
  ]);
  // A registration from before, with Kepler's address as env: not current (ACP agents refuse a stdio server with env).
  const c = JSON.parse(fs.readFileSync(configFile, "utf8"));
  c.mcpServers[MCP_NAME] = { type: "stdio", command: node, args: [server], env: { KEPLER_URL: "http://127.0.0.1:8099" } };
  fs.writeFileSync(configFile, JSON.stringify(c));
  assert.deepEqual(mcpStatus({ server, port: 8099, configFile }), { registered: true, current: false });
  assert.equal(JSON.parse(fs.readFileSync(configFile, "utf8")).mcpServers.other.command, "x", "the rest of the config untouched");
});

test("the node it names: process.execPath on Windows; elsewhere the PATH node that is this binary, which an upgrade keeps", () => {
  // A Homebrew install as the file system sees it: the links on PATH and the versioned Cellar binary they lead to.
  const cellar = "/opt/homebrew/Cellar/node@22/22.21.1/bin/node";
  const links = { "/opt/homebrew/opt/node@22/bin/node": cellar, "/opt/homebrew/bin/node": "/opt/homebrew/Cellar/node/25.2.0/bin/node", [cellar]: cellar, "/usr/bin/node": "/usr/bin/node" };
  const realpath = (p) => { if (!links[p]) throw Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" }); return links[p]; };
  const mac = (pathEnv) => stableNodePath({ platform: "darwin", execPath: cellar, pathEnv, realpath });
  assert.equal(mac("/Users/alex/bin:/opt/homebrew/bin:/opt/homebrew/opt/node@22/bin:/usr/bin"), "/opt/homebrew/opt/node@22/bin/node", "the first one that is this binary, not another node");
  assert.equal(mac("/usr/bin:relative/bin"), cellar, "none on PATH is this binary");
  assert.equal(stableNodePath({ platform: "darwin", execPath: "/gone/node", pathEnv: "/usr/bin", realpath }), "/gone/node");
  assert.equal(stableNodePath({ platform: "win32", execPath: "C:\\Program Files\\nodejs\\node.exe", pathEnv: "/opt/homebrew/bin", realpath: () => assert.fail("asked") }), "C:\\Program Files\\nodejs\\node.exe");
});

test("an older registration of the resolved Cellar path is not current: the VS Code step registers the stable one", () => {
  const file = path.join(dir, "older.json");
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { [MCP_NAME]: { type: "stdio", command: "/opt/homebrew/Cellar/node@22/22.21.1/bin/node", args: [server], env: {} } } }));
  assert.deepEqual(mcpStatus({ server, port: 8081, configFile: file }), { registered: true, current: false });
});

test("taken out again when Kepler goes, in both, and only where the entry is this Kepler's", async () => {
  const claude = path.join(dir, "leaving.json"), copilotConfig = path.join(dir, "leaving-copilot.json"), asked = [];
  const entries = (file, at) => fs.writeFileSync(file, JSON.stringify({ mcpServers: { [MCP_NAME]: { command: node, args: [at] } } }));
  const leave = () => unregisterMcp({ server, cli, configFile: claude, copilotConfig, run: async (args) => { asked.push(args); } });
  assert.deepEqual(await leave(), [], "never registered");
  entries(claude, path.join(dir, "another", "knowledge-server.mjs"));
  assert.deepEqual(await leave(), [], "another Kepler's");
  entries(claude, server); entries(copilotConfig, server);
  assert.deepEqual(await leave(), ["Claude Code", "Copilot"]);
  assert.deepEqual([logged().at(-1), asked], [["mcp", "remove", "--scope", "user", MCP_NAME], [["mcp", "remove", MCP_NAME]]]);
});

test("without the CLI: said so", async () => {
  await assert.rejects(registerMcp({ server, port: 8081, cli: { missing: "no CLI for this platform" }, configFile }), /no CLI for this platform/);
});

test("the Copilot CLI: registered through its own mcp add, written as Copilot writes it (type local, tools)", async () => {
  const copilotFile = path.join(dir, "mcp-config.json");
  const ran = [];
  // As `copilot mcp add/remove` changes ~/.copilot/mcp-config.json (checked against Copilot CLI 1.0.106).
  const run = async (args) => {
    ran.push(args);
    const c = fs.existsSync(copilotFile) ? JSON.parse(fs.readFileSync(copilotFile, "utf8")) : { mcpServers: {} };
    if (args[1] === "remove") delete c.mcpServers[args[2]];
    if (args[1] === "add") { const cut = args.indexOf("--"); c.mcpServers[args[2]] = { tools: ["*"], type: "local", command: args[cut + 1], args: args.slice(cut + 2) }; }
    fs.writeFileSync(copilotFile, JSON.stringify(c));
  };
  assert.deepEqual(copilotMcpStatus({ server, port: 8099, configFile: copilotFile }), { registered: false, current: false });
  assert.deepEqual(await registerCopilotMcp({ server, port: 8099, run, configFile: copilotFile }), { registered: true, current: true });
  assert.deepEqual(ran, [["mcp", "add", MCP_NAME, "--", node, server, "--url", "http://127.0.0.1:8099"]]);
  assert.deepEqual(await registerCopilotMcp({ server, port: 8081, run, configFile: copilotFile }), { registered: true, current: true });
  assert.deepEqual(ran.slice(-2), [["mcp", "remove", MCP_NAME], ["mcp", "add", MCP_NAME, "--", node, server]]);
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
