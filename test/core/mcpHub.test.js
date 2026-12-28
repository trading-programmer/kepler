// The MCP servers every session shares (assistant/mcpHub.js): a built-in one only while its plugin is active and its
// tools are on, on a port Kepler picked once and keeps, each run once with its port and the token, started again when it
// ends (sooner after a long run), ended with Kepler by closing its stdin, and registered in Claude Code as itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { startMcpHub, hubToken, hubMcpServers, hubServers, hubPorts, assignHubPorts, portFree, registrationPlan, registerHubServers } from "../../assistant/mcpHub.js";

const SERVERS = [
  { name: "ci-tools", port: 8092, command: "node", args: ["ci/server.js"] },
  { name: "cloud-tools", port: 8093, command: "node", args: ["cloud/server.js"] },
];
function fakeSpawn() {
  const calls = [];
  const spawn = (command, args, opts) => {
    const child = new EventEmitter();
    child.stdin = { ended: false, end() { this.ended = true; } };
    calls.push({ command, args, port: opts.env.MCP_HTTP_PORT, token: opts.env.MCP_HTTP_TOKEN, child });
    return child;
  };
  return { spawn, calls };
}
const quiet = { log() {}, warn() {} };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("each server runs once, on its port with the token; none configured, nothing runs", () => {
  const f = fakeSpawn();
  const hub = startMcpHub({ servers: SERVERS, spawn: f.spawn, token: () => "t".repeat(48), log: quiet });
  assert.deepEqual(f.calls.map((c) => [c.command, c.args[0], c.port, c.token.length]), [["node", "ci/server.js", "8092", 48], ["node", "cloud/server.js", "8093", 48]]);
  hub.stop();
  assert.ok(f.calls.every((c) => c.child.stdin.ended), "Kepler's end closes their stdin");
  const none = fakeSpawn();
  startMcpHub({ servers: [], spawn: none.spawn, token: () => { throw new Error("no token without servers"); }, log: quiet }).stop();
  assert.equal(none.calls.length, 0);
});

test("an entry without a command is one of Kepler's own, run by mcp/hub/serve.mjs; an unknown one is refused", () => {
  const f = fakeSpawn();
  startMcpHub({ servers: [{ name: "kepler-jenkins", port: 8093 }], spawn: f.spawn, token: () => "t".repeat(48), log: quiet }).stop();
  assert.equal(f.calls[0].command, process.execPath);
  assert.match(f.calls[0].args[0].replace(/\\/g, "/"), /\/mcp\/hub\/serve\.mjs$/);
  assert.equal(f.calls[0].args[1], "kepler-jenkins");
  assert.ok(fs.existsSync(f.calls[0].args[0]));
  assert.throws(() => startMcpHub({ servers: [{ name: "nope", port: 1 }], spawn: f.spawn, token: () => "t".repeat(48), log: quiet }), /no built-in server 'nope'/);
});

test("a turn that must not write gets the built-in ones over HTTP, read only, with the token; none from elsewhere", () => {
  const servers = [{ name: "kepler-jenkins", port: 8092 }, { name: "kepler-atlassian", port: 8093 }, { name: "other", port: 9000, command: "node", args: ["x.js"] }];
  const token = () => "t".repeat(48);
  assert.deepEqual(hubMcpServers({ read: true, servers, token }), {
    "kepler-jenkins": { type: "http", url: "http://127.0.0.1:8092/mcp/read", headers: { Authorization: `Bearer ${"t".repeat(48)}` } },
    "kepler-atlassian": { type: "http", url: "http://127.0.0.1:8093/mcp/read", headers: { Authorization: `Bearer ${"t".repeat(48)}` } },
  });
  assert.equal(hubMcpServers({ servers, token })["kepler-jenkins"].url, "http://127.0.0.1:8092/mcp");
  assert.deepEqual(hubMcpServers({ read: true, servers: [], token: () => { throw new Error("no token without servers"); } }), {});
  // A server with only writing tools (Groovy) is no read-only turn's; a turn that may write gets it.
  const builtIn = { "kepler-jenkins": { plugin: "jenkins" }, "kepler-groovy": { plugin: "jenkins-groovy", readTools: false } };
  const withGroovy = [{ name: "kepler-jenkins", port: 8092 }, { name: "kepler-groovy", port: 8094 }];
  assert.deepEqual(Object.keys(hubMcpServers({ read: true, servers: withGroovy, token, builtIn })), ["kepler-jenkins"]);
  assert.deepEqual(Object.keys(hubMcpServers({ servers: withGroovy, token, builtIn })), ["kepler-jenkins", "kepler-groovy"]);
});

test("a server that ends is started again, waiting longer each time it ends soon; stopped, never again", async () => {
  const f = fakeSpawn(), warns = [];
  const hub = startMcpHub({ servers: SERVERS.slice(0, 1), spawn: f.spawn, token: () => "t".repeat(48), log: { log() {}, warn: (m) => warns.push(m) }, retryMs: 10, retryMaxMs: 40, steadyMs: 60_000 });
  f.calls[0].child.emit("exit", 1);
  await wait(25);
  assert.equal(f.calls.length, 2, "again after 10 ms");
  f.calls[1].child.emit("exit", 1);
  await wait(12);
  assert.equal(f.calls.length, 2, "not yet: 20 ms now");
  await wait(20);
  assert.equal(f.calls.length, 3);
  assert.match(warns[0], /\[mcp:ci-tools\] ended \(exit 1\): again in 0 s/);
  hub.stop();
  f.calls[2].child.emit("exit", 0);
  await wait(60);
  assert.equal(f.calls.length, 3, "stopped: not started again");
});

test("the token is made once and read after; a file without one is an error, not a new token", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kepler-hub-")), "mcp-http.json");
  const a = hubToken(file);
  assert.match(a, /^[0-9a-f]{48}$/);
  assert.equal(hubToken(file), a);
  fs.writeFileSync(file, JSON.stringify({ token: "short" }));
  assert.throws(() => hubToken(file), /holds no token/);
});

test("what runs: a built-in server while its plugin is active and its tools are on, on its kept port, then the ones from elsewhere; mistakes refused", () => {
  const config = (plugins, servers = []) => ({ plugins, mcpHub: { servers } });
  const active = (id) => id === "jenkins";
  const ports = { "kepler-jenkins": 8092, "kepler-atlassian": 8093 };
  const other = { name: "ci-tools", port: 9001, command: "node", args: ["x.js"] };
  assert.deepEqual(hubServers({ config: config({ jenkins: {}, atlassian: {} }, [other]), active, ports }), [{ name: "kepler-jenkins", port: 8092 }, other], "on unless switched off; atlassian not active");
  assert.deepEqual(hubServers({ config: config({ jenkins: { claudeTools: false } }), active, ports }), [], "tools switched off: no server");
  assert.deepEqual(hubServers({ config: config({ jenkins: {} }), active, ports: {} }), [], "no port kept yet: not yet");
  assert.throws(() => hubServers({ config: config({ jenkins: {} }, [{ name: "x", port: 8092, command: "node" }]), active, ports }), /port 8092 is used twice/);
  assert.throws(() => hubServers({ config: config({}, [{ name: "kepler-jenkins", port: 9000, command: "node" }]), active, ports }), /built in; switch its tools in the jenkins plugin's settings/);
  assert.throws(() => hubServers({ config: config({}, [{ name: "x", port: 9000 }]), active, ports }), /not a server/);
  assert.throws(() => hubServers({ config: config({ jenkins: {} }), active, ports: { "kepler-jenkins": 70000 } }), /not a port/);
});

test("ports: a server that is to run gets the port its old setting named, else the first free one from 8091; kept with the token", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kepler-hub-")), "mcp-http.json");
  const token = hubToken(file);
  const builtIn = { "kepler-atlassian": { plugin: "atlassian" }, "kepler-jenkins": { plugin: "jenkins" }, "kepler-cloud": { plugin: "cloud" } };
  const config = { plugins: { atlassian: { mcpPort: 9100 }, jenkins: {}, cloud: { claudeTools: false } }, mcpHub: { servers: [{ name: "x", port: 8092, command: "node" }] } };
  const busy = new Set([8091]); // something else listens there
  const ports = await assignHubPorts({ config, active: () => true, builtIn, file, free: async (p) => !busy.has(p), keplerPort: 8093 });
  assert.deepEqual(ports, { "kepler-atlassian": 9100, "kepler-jenkins": 8094 }, "8091 busy, 8092 another hub server's, 8093 Kepler's; the cloud plugin's tools off");
  assert.deepEqual(hubPorts(file), ports, "kept");
  assert.equal(hubToken(file), token, "the token kept with them");
  const again = await assignHubPorts({ config: { plugins: { jenkins: { mcpPort: 9200 } } }, active: () => true, builtIn: { "kepler-jenkins": { plugin: "jenkins" } }, file, free: async () => { throw new Error("no new port asked for"); } });
  assert.equal(again["kepler-jenkins"], 8094, "a kept port stays");
});

test("a port is taken when a program listens on it, on every address as well as on this computer's own", async () => {
  for (const host of [undefined, "127.0.0.1"]) {
    const other = net.createServer();
    await new Promise((ok) => other.listen({ port: 0, host }, ok));
    const { port } = other.address();
    assert.equal(await portFree(port), false, host ?? "every address");
    await new Promise((ok) => other.close(ok));
    assert.equal(await portFree(port), true);
  }
});

test("Claude Code: each running built-in server registered as itself with the token, a changed one replaced, one that stopped taken out, others left alone", () => {
  const builtIn = { "kepler-atlassian": { plugin: "atlassian" }, "kepler-jenkins": { plugin: "jenkins" }, "kepler-cloud": { plugin: "cloud" } };
  const t = "t".repeat(48), auth = `Bearer ${t}`;
  const servers = [{ name: "kepler-atlassian", port: 8091 }, { name: "kepler-jenkins", port: 8092 }, { name: "ci-tools", port: 9001, command: "node" }];
  const entries = {
    "kepler-atlassian": { type: "http", url: "http://127.0.0.1:8091/mcp", headers: { Authorization: auth } }, // current
    "kepler-jenkins": { type: "http", url: "http://127.0.0.1:8099/mcp", headers: { Authorization: auth } }, // another port
    "kepler-cloud": { type: "http", url: "http://127.0.0.1:8093/mcp", headers: { Authorization: auth } }, // no longer runs
    "team-tools": { type: "http", url: "https://example.test/mcp" }, // someone else's: left alone
  };
  assert.deepEqual(registrationPlan({ servers, token: t, entries, builtIn }), [
    { remove: "kepler-jenkins" }, { add: "kepler-jenkins", url: "http://127.0.0.1:8092/mcp", auth },
    { remove: "kepler-cloud" },
  ]);
  assert.deepEqual(registrationPlan({ servers: servers.slice(0, 1), token: t, entries: { "kepler-atlassian": entries["kepler-atlassian"] }, builtIn }), [], "all current: nothing to do");
});

test("Claude Code: the plan goes through its CLI, the token as an argument; nothing to change, the CLI not even looked for", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-claude-"));
  const configFile = path.join(dir, ".claude.json");
  fs.writeFileSync(configFile, JSON.stringify({ mcpServers: {} }));
  const script = path.join(dir, "fake-claude.mjs"), log = path.join(dir, "calls.json");
  fs.writeFileSync(script, `import fs from "node:fs"; const f = ${JSON.stringify(log)}; const a = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : []; a.push(process.argv.slice(2)); fs.writeFileSync(f, JSON.stringify(a));`);
  const builtIn = { "kepler-jenkins": { plugin: "jenkins" } };
  const changed = await registerHubServers({ servers: [{ name: "kepler-jenkins", port: 8092 }], token: () => "t".repeat(48), cli: { file: process.execPath, args: [script] }, configFile, builtIn });
  assert.deepEqual(changed, ["kepler-jenkins"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(log, "utf8")), [["mcp", "add", "--scope", "user", "--transport", "http", "kepler-jenkins", "http://127.0.0.1:8092/mcp", "--header", `Authorization: Bearer ${"t".repeat(48)}`]]);
  fs.writeFileSync(configFile, JSON.stringify({ mcpServers: { "kepler-jenkins": { type: "http", url: "http://127.0.0.1:8092/mcp", headers: { Authorization: `Bearer ${"t".repeat(48)}` } } } }));
  assert.deepEqual(await registerHubServers({ servers: [{ name: "kepler-jenkins", port: 8092 }], token: () => "t".repeat(48), cli: null, configFile, builtIn }), []);
});
