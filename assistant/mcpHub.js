// assistant/mcpHub.js — MCP servers every session shares. Each Claude session would otherwise start its own copy of
// every MCP server (tens of MB each); a hub server runs once, over Streamable HTTP on 127.0.0.1 with MCP_HTTP_PORT and
// MCP_HTTP_TOKEN, and every session that names it by URL (with the token as a bearer header) reaches the same one.
//
// Two kinds: Kepler's own (mcp/hub/index.mjs, run by mcp/hub/serve.mjs), each belonging to a plugin and running while
// that plugin is active and its "Tools for Claude sessions" are on (plugins.<id>.claudeTools, on unless switched off);
// and servers from elsewhere in config mcpHub.servers ({ name, port, command, args }) that take the same two variables.
// Started with Kepler; one that ends is started again after 5 s, twice that each time it ends again soon (up to 5 min;
// 10 min up and it is 5 s again). A server ends itself when Kepler's pipe to its stdin closes (on Windows a child
// outlives its parent, and would hold its port against the next start's).
//
// The owner picks no port: Kepler gives each of its own servers one the first time it runs (the first free one from
// 8091 on) and keeps it with the token in data/mcp-http.json, so a server keeps its port over restarts. Each running one
// is registered in Claude Code as itself (kepler-*, over HTTP with the token) through Claude Code's CLI, and its entry
// taken out again once it no longer runs; so every Claude session on this computer gets its tools. Kepler's own servers
// are named kepler-*, so they never collide with the owner's other servers there.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn as nodeSpawn, execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { getConfig } from "../core/config.js";
import { isPluginActive } from "../core/plugins.js";
import { SERVERS as BUILT_IN } from "../mcp/hub/index.mjs";

const TOKEN_FILE = path.resolve("data/mcp-http.json");
const SERVE = fileURLToPath(new URL("../mcp/hub/serve.mjs", import.meta.url));
const RETRY_MS = 5_000, RETRY_MAX_MS = 5 * 60_000, STEADY_MS = 10 * 60_000;
const PORT_BASE = 8091; // the first port a built-in server is offered

// data/mcp-http.json: { token, ports: { <server>: port } } — null before the first start.
function readHubFile(file) {
  if (!fs.existsSync(file)) return null;
  const d = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!/^[0-9a-f]{48}$/.test(d.token ?? "")) throw new Error(`${file} holds no token`);
  return d;
}
function writeHubFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
}

// The bearer token the servers take and the sessions send: made once, then read.
export function hubToken(file = TOKEN_FILE) {
  const d = readHubFile(file);
  if (d) return d.token;
  const token = randomBytes(24).toString("hex");
  writeHubFile(file, { token, ports: {} });
  return token;
}

// Each built-in server's port as kept.
export const hubPorts = (file = TOKEN_FILE) => readHubFile(file)?.ports ?? {};

const validPort = (p) => Number.isInteger(p) && p >= 1 && p <= 65535;
const toolsOn = (config, plugin) => config.plugins?.[plugin]?.claudeTools !== false;
const wanted = (config, active, builtIn) => Object.entries(builtIn).filter(([, s]) => active(s.plugin) && toolsOn(config, s.plugin));

// Whether nothing listens on the port here. Asked of 127.0.0.1 and of every address: Windows lets a server on the one
// start beside a program on all of them, and it would take that program's calls from this computer.
const canListen = (port, host) => new Promise((resolve) => {
  const s = net.createServer();
  s.once("error", () => resolve(false));
  s.listen({ port, host }, () => s.close(() => resolve(true)));
});
export const portFree = async (port) => await canListen(port, "127.0.0.1") && canListen(port);

// A port for each built-in server that is to run and has none yet: the one its plugin's old MCP port setting named
// (plugins.<id>.mcpPort, before Kepler picked them), else the first free one from 8091 on — none Kepler, another hub
// server or something else here uses. Kept; returns every kept port.
export async function assignHubPorts({ config = getConfig(), active = isPluginActive, builtIn = BUILT_IN, file = TOKEN_FILE, free = portFree, keplerPort = Number(process.env.PORT || 8081) } = {}) {
  const token = hubToken(file), ports = { ...hubPorts(file) };
  const missing = wanted(config, active, builtIn).filter(([name]) => !ports[name]);
  if (!missing.length) return ports;
  const taken = new Set([keplerPort, ...Object.values(ports), ...(config.mcpHub?.servers ?? []).map((s) => s.port)]);
  for (const [name, s] of missing) {
    const legacy = Number(config.plugins?.[s.plugin]?.mcpPort ?? 0);
    let port = validPort(legacy) && !taken.has(legacy) ? legacy : 0;
    for (let p = PORT_BASE; !port && p < PORT_BASE + 200; p++) if (!taken.has(p) && await free(p)) port = p;
    if (!port) throw new Error(`MCP server ${name}: no free port from ${PORT_BASE} on`);
    ports[name] = port;
    taken.add(port);
  }
  writeHubFile(file, { token, ports });
  return ports;
}

// What runs: each built-in server whose plugin is active, whose tools are on and which has its port, then the servers
// from elsewhere. Throws on an entry that is no server, a built-in name in mcpHub.servers, or a name or port given twice.
export function hubServers({ config = getConfig(), active = isPluginActive, builtIn = BUILT_IN, ports = hubPorts() } = {}) {
  const own = wanted(config, active, builtIn).filter(([name]) => ports[name]).map(([name]) => ({ name, port: ports[name] }));
  const other = config.mcpHub?.servers ?? [];
  for (const d of other) {
    if (!d?.name || !d.command) throw new Error(`mcpHub.servers: not a server (name, port, command): ${JSON.stringify(d)}`);
    if (builtIn[d.name]) throw new Error(`mcpHub.servers: ${d.name} is built in; switch its tools in the ${builtIn[d.name].plugin} plugin's settings`);
  }
  const all = [...own, ...other];
  for (const s of all) if (!validPort(s.port)) throw new Error(`MCP server ${s.name}: not a port: ${s.port}`);
  const dup = (key) => all.find((s, i) => all.findIndex((t) => t[key] === s[key]) !== i);
  if (dup("name")) throw new Error(`MCP server name ${dup("name").name} is used twice`);
  if (dup("port")) throw new Error(`MCP port ${dup("port").port} is used twice`);
  return all;
}

// The built-in servers as an SDK query's mcpServers, with the token. read: their read-only endpoint (/mcp/read) — for
// a turn that must not write (another person's chat turn, an eval); a server with no reading tools is left out then. A
// server from elsewhere is left out: it has no such endpoint, and nothing is known of what its tools do.
export function hubMcpServers({ read, servers, token = hubToken, builtIn = BUILT_IN } = {}) {
  const own = (servers ?? hubServers()).filter((s) => !s.command && !(read && builtIn[s.name]?.readTools === false));
  if (!own.length) return {};
  const key = token();
  return Object.fromEntries(own.map((s) => [s.name, {
    type: "http",
    url: `http://127.0.0.1:${s.port}/mcp${read ? "/read" : ""}`,
    headers: { Authorization: `Bearer ${key}` },
  }]));
}

// servers: what to run (hubServers()); spawn, token, log, retryMs: a test's own.
export function startMcpHub({ servers, spawn = nodeSpawn, token = hubToken, log = console, retryMs = RETRY_MS, retryMaxMs = RETRY_MAX_MS, steadyMs = STEADY_MS } = {}) {
  servers ??= hubServers();
  let stopped = false;
  const runs = [];
  if (!servers.length) return { stop() {}, runs };
  const key = token();
  for (const def of servers) {
    if (!def.name || !validPort(def.port)) throw new Error(`MCP hub: not a server: ${JSON.stringify(def)}`);
    if (!def.command && !BUILT_IN[def.name]) throw new Error(`MCP hub: no built-in server '${def.name}' (known: ${Object.keys(BUILT_IN).join(", ")}) and no command`);
    const [command, args] = def.command ? [def.command, def.args ?? []] : [process.execPath, [SERVE, def.name]];
    const run = { def, child: null, wait: retryMs, timer: null };
    const up = () => {
      run.timer = null;
      const startedAt = Date.now();
      const child = spawn(command, args, {
        env: { ...process.env, MCP_HTTP_PORT: String(def.port), MCP_HTTP_TOKEN: key },
        stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
      });
      run.child = child;
      for (const s of [child.stdout, child.stderr]) {
        s?.setEncoding("utf8");
        s?.on("data", (d) => d.split(/\r?\n/).filter((l) => l.trim()).forEach((l) => log.log(`[mcp:${def.name}] ${l}`)));
      }
      child.on("exit", (code) => {
        run.child = null;
        if (stopped) return;
        if (Date.now() - startedAt >= steadyMs) run.wait = retryMs;
        log.warn(`[mcp:${def.name}] ended (exit ${code}): again in ${Math.round(run.wait / 1000)} s`);
        run.timer = setTimeout(up, run.wait);
        run.timer.unref?.();
        run.wait = Math.min(run.wait * 2, retryMaxMs);
      });
    };
    up();
    runs.push(run);
  }
  return {
    runs,
    // Each server ended (its stdin closed: it exits by itself) and none started again.
    stop() {
      stopped = true;
      for (const r of runs) { clearTimeout(r.timer); r.child?.stdin?.end(); }
    },
  };
}

// What Claude Code's user config must change so it has exactly the built-in servers that run: each as kepler-* over
// HTTP with the token (added, or replaced when its address or token differs), and the entry of a built-in one that
// does not run taken out. Entries of other names are none of Kepler's business.
export function registrationPlan({ servers, token, entries = {}, builtIn = BUILT_IN }) {
  const plan = [];
  const running = new Map(servers.filter((s) => !s.command && builtIn[s.name]).map((s) => [s.name, s]));
  for (const [name, s] of running) {
    const url = `http://127.0.0.1:${s.port}/mcp`, auth = `Bearer ${token}`, e = entries[name];
    const current = e?.type === "http" && e.url === url && e.headers?.Authorization === auth;
    if (current) continue;
    if (e) plan.push({ remove: name });
    plan.push({ add: name, url, auth });
  }
  for (const name of Object.keys(builtIn)) if (!running.has(name) && entries[name]) plan.push({ remove: name });
  return plan;
}

// The plan carried out through Claude Code's CLI (the one the Agent SDK brings; the token goes as an argument, never
// to a log). Returns the names changed.
export async function registerHubServers({ servers, token = hubToken, cli, configFile, builtIn = BUILT_IN } = {}) {
  const setup = await import("../core/setup.js"); // its CLI lookup and Claude Code's config path; not loaded before
  cli ??= setup.agentSdkCli();
  configFile ??= setup.claudeUserConfig();
  let entries = {};
  try { entries = JSON.parse(fs.readFileSync(configFile, "utf8")).mcpServers ?? {}; } catch (e) { if (e.code !== "ENOENT") throw new Error(`Claude Code's config (${configFile}) could not be read: ${e.message}`); }
  const plan = registrationPlan({ servers: servers ?? hubServers(), token: token(), entries, builtIn });
  if (!plan.length) return [];
  if (!cli?.file) throw new Error(cli?.missing ?? "Claude Code's CLI is missing: run npm install in Kepler's folder");
  const run = (args) => new Promise((resolve, reject) => {
    execFile(cli.file, [...cli.args, ...args], { timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || stdout).trim().split(/\r?\n/)[0] || err.message));
      else resolve();
    });
  });
  for (const step of plan) {
    if (step.remove) await run(["mcp", "remove", "--scope", "user", step.remove]);
    else await run(["mcp", "add", "--scope", "user", "--transport", "http", step.add, step.url, "--header", `Authorization: ${step.auth}`]);
  }
  return [...new Set(plan.map((s) => s.add ?? s.remove))];
}

// At Kepler's start: ports for the servers that are to run, the hub, then their entries in Claude Code. A registration
// that fails leaves the servers running (a session can still be pointed at them by hand) and says why.
export async function bootMcpHub({ log = console } = {}) {
  await assignHubPorts();
  const servers = hubServers();
  const hub = startMcpHub({ servers, log });
  // A second Kepler on the same machine (a demo instance) leaves Claude Code's entries to the first: registering would
  // remove the servers it does not run itself (config mcpHub.register false).
  if (getConfig().mcpHub?.register === false) return hub;
  try {
    const changed = await registerHubServers({ servers });
    if (changed.length) log.log(`[mcp] registered in Claude Code: ${changed.join(", ")}`);
  } catch (e) {
    log.warn(`[mcp] could not register the hub servers in Claude Code: ${e.message}`);
  }
  return hub;
}
