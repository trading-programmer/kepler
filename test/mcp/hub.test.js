// Kepler's built-in MCP servers (mcp/hub): each lists the tools Claude sessions and the watchdog's watch plan know by
// name, with schemas zod 4 turned into JSON. A read-only build (/mcp/read: other people's chat turns, evals) has no
// writing tool; a writing tool does nothing without its confirmation phrase. Served over HTTP (as assistant/mcpHub.js runs
// them) a call needs the token, only POST is taken, and the server ends when its stdin closes. No tool reaches a real
// Jira or Jenkins here.
import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { getConfig } from "../../core/config.js";
import { SERVERS } from "../../mcp/hub/index.mjs";

const SERVE = fileURLToPath(new URL("../../mcp/hub/serve.mjs", import.meta.url));
const READS = {
  "kepler-atlassian": ["jira_search", "jira_get_issue", "confluence_search", "confluence_get_page"],
  "kepler-jenkins": ["jenkins_pipelines", "jenkins_list_jobs", "jenkins_list_builds", "jenkins_get_build", "jenkins_console", "jenkins_queue"],
  "kepler-groovy": [],
};
const WRITES = {
  "kepler-atlassian": ["jira_create_issue", "jira_update_issue", "jira_comment", "jira_transition", "confluence_create_page", "confluence_update_page", "confluence_add_comment"],
  "kepler-jenkins": ["jenkins_trigger"],
  "kepler-groovy": ["jenkins_groovy"],
};

// Jenkins as the test sets it up (plugin settings and token), put back after.
function jenkinsAt(t, settings) {
  const plugins = getConfig().plugins, before = plugins.jenkins, token = process.env.JENKINS_TOKEN;
  plugins.jenkins = { url: "http://jenkins.test", user: "alex", ...settings };
  process.env.JENKINS_TOKEN = "jenkins-token";
  t.after(() => {
    if (before === undefined) delete plugins.jenkins; else plugins.jenkins = before;
    if (token === undefined) delete process.env.JENKINS_TOKEN; else process.env.JENKINS_TOKEN = token;
  });
}

async function connect(server) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

async function toolsOf(server) {
  const client = await connect(server);
  const { tools } = await client.listTools();
  await client.close();
  return tools;
}

test("each server lists its tools under the names the sessions know; the read-only build only its reading ones", async () => {
  const built = Object.entries(SERVERS).filter(([, s]) => s.load); // one that speaks HTTP itself has its own checks (test/plugins/browser.test.js)
  assert.deepEqual(built.map(([name]) => name).sort(), Object.keys(READS).sort());
  assert.equal(SERVERS["kepler-browser"].readTools, false, "no turn that must not write gets the browser");
  for (const [name, { load }] of built) {
    const { build } = await load();
    const all = await toolsOf(build());
    assert.deepEqual(all.map((t) => t.name).sort(), [...READS[name], ...WRITES[name]].sort(), name);
    for (const t of all) {
      assert.equal(t.inputSchema.type, "object", `${name} ${t.name}`);
      assert.equal(t.annotations.readOnlyHint, READS[name].includes(t.name), `${name} ${t.name}`);
      assert.equal("confirmation" in t.inputSchema.properties, WRITES[name].includes(t.name), `${name} ${t.name}: a writing tool asks for its phrase`);
    }
    // A server with no reading tools is never a read-only turn's (index.mjs readTools: false).
    if (READS[name].length) assert.deepEqual((await toolsOf(build({ readOnly: true }))).map((t) => t.name).sort(), [...READS[name]].sort(), `${name} read-only`);
    else assert.equal(SERVERS[name].readTools, false, `${name}: no reading tools, so marked`);
  }
});

test("a string map stays a string map in the tool's schema (zod 4's record takes key and value)", async () => {
  const jenkins = await toolsOf((await SERVERS["kepler-jenkins"].load()).build());
  assert.equal(jenkins.find((t) => t.name === "jenkins_trigger").inputSchema.properties.parameters.additionalProperties.type, "string");
  const atlassian = await toolsOf((await SERVERS["kepler-atlassian"].load()).build());
  assert.ok(atlassian.find((t) => t.name === "jira_update_issue").inputSchema.required.includes("fields"));
});

test("a writing tool without its phrase does nothing and says what it would do; with it, it acts", async (t) => {
  jenkinsAt(t, {});
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url: String(url), method: init.method });
    return new Response(null, { status: 201, headers: { location: "http://jenkins.test/queue/item/7/" } });
  });
  const client = await connect((await SERVERS["kepler-jenkins"].load()).build());
  for (const confirmation of [undefined, "yes", "I confirm this Jira write"]) {
    const r = await client.callTool({ name: "jenkins_trigger", arguments: { job: "Backend/web-app", ...(confirmation && { confirmation }) } });
    assert.match(r.content[0].text, /^BLOCKED, nothing was done: build Backend\/web-app\. Describe it to the user/);
  }
  assert.equal(calls.length, 0);
  const done = await client.callTool({ name: "jenkins_trigger", arguments: { job: "Backend/web-app", confirmation: "I confirm this Jenkins build" } });
  assert.deepEqual(JSON.parse(done.content[0].text), { triggered: "Backend/web-app", queue: "http://jenkins.test/queue/item/7/" });
  assert.deepEqual(calls, [{ method: "POST", url: "http://jenkins.test/job/Backend/job/web-app/build" }]);
  await client.close();
});

test("jenkins_pipelines: one line a pipeline, the failing first, with the path jenkins_console takes", async (t) => {
  jenkinsAt(t, { folders: ["Backend"] });
  const threeDays = Date.now() - 3 * 86_400_000;
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = String(url);
    if (u.endsWith("tree=mode")) return new Response("{}");
    if (!u.includes("/job/Backend/")) return new Response("", { status: 404 });
    return new Response(JSON.stringify({ jobs: [
      { name: "tool", color: "blue", url: "http://jenkins.test/job/Backend/job/tool/", lastBuild: { number: 4, timestamp: threeDays } },
      { name: "billing-service", _class: "WorkflowMultiBranchProject", jobs: [{ name: "feature%2FPROJ-1", color: "red", url: "http://jenkins.test/job/Backend/job/billing-service/job/feature%252FPROJ-1/", lastBuild: { number: 5, timestamp: threeDays } }] },
    ] }));
  });
  const client = await connect((await SERVERS["kepler-jenkins"].load()).build());
  const lines = (await client.callTool({ name: "jenkins_pipelines", arguments: {} })).content[0].text.split("\n");
  assert.deepEqual(lines, [
    "2 pipelines: 1 failed, 1 success. The path at a line's end is its job for jenkins_console.",
    "[FAILED] Backend / billing-service @ feature/PROJ-1 #5 · 3 d ago · /job/Backend/job/billing-service/job/feature%252FPROJ-1",
    "[SUCCESS] Backend / tool #4 · 3 d ago · /job/Backend/job/tool",
  ]);
  await client.close();
});

const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });

test("over HTTP: the token is the key, only POST is taken, /mcp/read has no writing tool; its stdin closed, it ends", async () => {
  const port = await freePort(), token = "k".repeat(48);
  const child = spawn(process.execPath, [SERVE, "kepler-jenkins"], { env: { ...process.env, MCP_HTTP_PORT: String(port), MCP_HTTP_TOKEN: token }, stdio: ["pipe", "ignore", "pipe"] });
  const exited = new Promise((ok) => child.on("close", (code) => ok(code)));
  await new Promise((ok, fail) => {
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => { if (d.includes("listening on")) ok(); });
    child.on("exit", (code) => fail(new Error(`ended before listening (exit ${code})`)));
  });
  const url = `http://127.0.0.1:${port}/mcp`;
  assert.equal((await fetch(url, { method: "POST" })).status, 401);
  assert.equal((await fetch(url, { headers: { Authorization: `Bearer ${"x".repeat(48)}` }, method: "POST" })).status, 401);
  assert.equal((await fetch(url, { headers: { Authorization: `Bearer ${token}` } })).status, 405);
  assert.equal((await fetch(`${url}/write`, { headers: { Authorization: `Bearer ${token}` }, method: "POST" })).status, 404);
  for (const [path, names] of [["/mcp", [...READS["kepler-jenkins"], ...WRITES["kepler-jenkins"]]], ["/mcp/read", READS["kepler-jenkins"]]]) {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}${path}`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [...names].sort(), path);
    await client.close();
  }
  child.stdin.end();
  assert.equal(await exited, 0);
});

test("an unknown server name is refused", async () => {
  const child = spawn(process.execPath, [SERVE, "nope"], { stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => { err += d; });
  const code = await new Promise((ok) => child.on("close", ok)); // after stderr is read to its end; "exit" may come first
  assert.notEqual(code, 0);
  assert.match(err, /No MCP server 'nope'/);
});
