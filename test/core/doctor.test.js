// Kepler Doctor (core/doctor.js): a read-only report over a fixture install — no server, no real data/, and a
// secret's value never in the output, only that it is set. Tools and the port are faked except where the probe
// itself is the point.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { buildDoctorReport, formatDoctorReport, parseDoctorArgs } from "../../core/doctor.js";

const SECRET = "sk-ant-doctor-test-secret-value"; // gitleaks:allow — a made-up key, to prove it never reaches the report

// A real database for Doctor's integrity check where this Node has SQLite built in; a header alone where it has not.
const { DatabaseSync } = await import("node:sqlite").catch(() => ({}));

// A minimal Kepler install: package.json, the packages it names, one valid plugin, a finished setup on Claude
// with local embeddings, and the Anthropic key stored as the wizard stores it.
function fixture(t, { config = {}, deps = true, claudeCli = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-doctor-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, text) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  write("package.json", JSON.stringify({
    name: "kepler", version: "0.7.0",
    dependencies: { express: "^4.0.0", "@anthropic-ai/claude-agent-sdk": "^0.3.0" },
    optionalDependencies: { "node-record-lpcm16": "^1.0.0" },
  }));
  if (deps) {
    for (const name of ["express", "@anthropic-ai/claude-agent-sdk", "node-record-lpcm16"]) {
      write(path.join("node_modules", ...name.split("/"), "package.json"), "{}");
    }
    if (claudeCli) {
      const exe = process.platform === "win32" ? "claude.exe" : "claude";
      write(path.join("node_modules", "@anthropic-ai", `claude-agent-sdk-${process.platform}-${process.arch}`, exe), "");
    }
  }
  write("plugins/demo/plugin.json", JSON.stringify({ id: "demo", name: "Demo", version: "0.1.0", description: "A demo.", server: "index.js" }));
  write("plugins/demo/index.js", "export default () => {};\n");
  write("data/config.json", JSON.stringify({
    setup: { completedAt: "2026-01-01T00:00:00.000Z" },
    llm: { chatProvider: "claude", backgroundProvider: "claude" },
    embeddings: { provider: "local" },
    workspace: { repoRoots: [root] },
    ...config,
  }));
  write("data/secrets.env", `ANTHROPIC_API_KEY="${SECRET}"\n`);
  if (DatabaseSync) {
    const db = new DatabaseSync(path.join(root, "data", "kepler.db"));
    db.exec("CREATE TABLE t (x)");
    db.close();
  } else {
    const db = Buffer.alloc(100);
    db.write("SQLite format 3\0", 0, "latin1");
    fs.writeFileSync(path.join(root, "data", "kepler.db"), db);
  }
  const browser = write("fake-browser", "");
  return { root, browser, write };
}

// git and the SDK's CLI answer, SoX and Copilot are absent unless a test says otherwise.
const runner = (answers = {}) => async (file, args) => {
  if (file === "git") return { ok: true, out: "git version 2.43.0" };
  if (file === "sox") return answers.sox ?? { ok: false, error: "not found" };
  if (file === "copilot") return answers.copilot ?? { ok: false, error: "not found" };
  if (args.includes("--version")) return { ok: true, out: "2.0.0 (Claude Code)" };
  return { ok: false, error: "not found" };
};

const report = (fx, extra = {}) => buildDoctorReport({
  root: fx.root,
  env: { BROWSER: fx.browser },
  homeDir: fx.root,
  runner: runner(),
  portProbe: async () => ({ state: "free" }),
  ...extra,
});
const check = (r, id) => r.checks.find((c) => c.id === id);

test("a healthy install reports ok, and no secret value reaches the report", async (t) => {
  const fx = fixture(t);
  const r = await report(fx);
  assert.equal(r.ok, true);
  assert.equal(r.summary.error, 0);
  assert.equal(check(r, "claude-auth").status, "ok");
  assert.equal(check(r, "database").status, "ok");
  assert.equal(check(r, "plugins").status, "ok");
  // SoX is absent in the fake runner: a warning about an optional tool, never an error.
  assert.equal(check(r, "sox").status, "warn");
  assert.ok(!JSON.stringify(r).includes(SECRET), "the JSON report must not carry the key");
  assert.ok(!formatDoctorReport(r).includes(SECRET), "the human report must not carry the key");
  assert.match(formatDoctorReport(r), /No errors/);
});

test("missing dependencies and an unreadable config are errors with fix hints", async (t) => {
  const fx = fixture(t, { deps: false });
  fx.write("data/config.json", "{ not json");
  const r = await report(fx);
  assert.equal(r.ok, false);
  assert.equal(check(r, "dependencies").status, "error");
  assert.match(check(r, "dependencies").hint, /npm install/);
  assert.equal(check(r, "data").status, "error");
  // Without the SDK installed its CLI is reported as unchecked, not as a second error.
  assert.equal(check(r, "claude-cli").status, "warn");
  assert.match(formatDoctorReport(r), /Fix the errors above/);
});

test("an unfinished setup warns instead of erroring: no key yet is the wizard's job", async (t) => {
  const fx = fixture(t, {
    config: {
      setup: { startedAt: "2026-01-01T00:00:00.000Z" },
      llm: undefined, embeddings: undefined, workspace: undefined,
    },
  });
  fs.rmSync(path.join(fx.root, "data", "secrets.env"));
  fs.rmSync(path.join(fx.root, "data", "kepler.db"));
  const r = await report(fx);
  assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => c.status === "error")));
  assert.equal(check(r, "data").status, "warn");
  assert.equal(check(r, "claude-auth").status, "warn");
  assert.equal(check(r, "embeddings").status, "warn");
  assert.equal(check(r, "database").status, "warn");
});

test("a finished setup without its keys is an error; a cloud flag counts as Claude access", async (t) => {
  const fx = fixture(t, { config: { embeddings: { provider: "voyage" } } });
  fs.rmSync(path.join(fx.root, "data", "secrets.env"));
  const r = await report(fx);
  assert.equal(check(r, "claude-auth").status, "error");
  assert.equal(check(r, "embeddings").status, "error");
  assert.match(check(r, "embeddings").detail, /VOYAGE_API_KEY/);

  const cloud = await report(fx, { env: { BROWSER: fx.browser, CLAUDE_CODE_USE_BEDROCK: "1" } });
  assert.equal(check(cloud, "claude-auth").status, "ok");
  assert.match(check(cloud, "claude-auth").detail, /Amazon Bedrock/);
});

test("Copilot-only needs no Claude key; its CLI and login are the check that matters", async (t) => {
  const fx = fixture(t, {
    claudeCli: false,
    config: { llm: { chatProvider: "copilot", backgroundProvider: "copilot" } },
  });
  fs.rmSync(path.join(fx.root, "data", "secrets.env"));
  const home = path.join(fx.root, "home");
  fs.mkdirSync(path.join(home, ".copilot"), { recursive: true });
  fs.writeFileSync(path.join(home, ".copilot", "config.json"), JSON.stringify({ lastLoggedInUser: { login: "someone", host: "github.com" } }));

  const signedIn = await report(fx, { homeDir: home, runner: runner({ copilot: { ok: true, out: "1.0.0" } }) });
  assert.equal(signedIn.ok, true, JSON.stringify(signedIn.checks.filter((c) => c.status === "error")));
  assert.equal(check(signedIn, "copilot").status, "ok");
  assert.equal(check(signedIn, "claude-auth"), undefined);
  // The SDK's CLI is missing, but Claude does not answer here: a warning, not an error.
  assert.equal(check(signedIn, "claude-cli").status, "warn");
  assert.ok(!JSON.stringify(signedIn).includes("someone"), "the Copilot login stays out of the report");

  const signedOut = await report(fx, { homeDir: fx.root, runner: runner({ copilot: { ok: true, out: "1.0.0" } }) });
  assert.equal(check(signedOut, "copilot").status, "error");
  assert.match(check(signedOut, "copilot").hint, /\/login/);
});

test("a broken JSON file is said broken, never quoted: a parse error's excerpt carries what stands near the fault", async (t) => {
  // the review of 2026-12-19: V8 quotes the text around the fault, and the report is pasted into issues
  const fx = fixture(t, { claudeCli: false, config: { llm: { chatProvider: "copilot", backgroundProvider: "copilot" } } });
  const home = path.join(fx.root, "home");
  fs.mkdirSync(path.join(home, ".copilot"), { recursive: true });
  fs.writeFileSync(path.join(home, ".copilot", "config.json"), '{ "lastLoggedInUser": { "login": someone-private } }');
  const copilot = await report(fx, { homeDir: home, runner: runner({ copilot: { ok: true, out: "1.0.0" } }) });
  assert.ok(!JSON.stringify(copilot).includes("someone"), "the Copilot login stays out, broken or not");
  fx.write("data/config.json", '{ "hook": https://hooks.example/x }');
  const config = await report(fx);
  assert.match(check(config, "data").detail, /not valid JSON/);
  assert.ok(!JSON.stringify(config).includes("https://ho"), "nothing of the file's text");
});

test("a broken plugin manifest, a missing repo folder and an old Node are errors", async (t) => {
  const fx = fixture(t, { config: { workspace: { repoRoots: [path.join(os.tmpdir(), "kepler-doctor-no-such-folder")] } } });
  fx.write("plugins/demo/plugin.json", JSON.stringify({ id: "demo" }));
  const r = await report(fx, { nodeVersion: "v20.11.0" });
  assert.equal(check(r, "node").status, "error");
  assert.equal(check(r, "plugins").status, "error");
  assert.equal(check(r, "repo-roots").status, "error");
});

test("the port probe tells a free port, a running Kepler and a stranger apart", async (t) => {
  const fx = fixture(t);
  const serve = async (handler) => {
    const server = http.createServer(handler);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    return server.address().port;
  };
  const keplerPort = await serve((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ status: "ok", version: "0.7.0", subsystems: { db: { ok: true } } }));
  });
  const strangerPort = await serve((req, res) => { res.end("hello"); });

  const running = await report(fx, { port: keplerPort, portProbe: null });
  assert.equal(check(running, "port").status, "ok");
  assert.match(check(running, "port").detail, /already answering/);

  const taken = await report(fx, { port: strangerPort, portProbe: null });
  assert.equal(check(taken, "port").status, "error");
  assert.match(check(taken, "port").hint, /PORT=8099/);

  // Bound as Kepler binds (no host): on Windows a bind to 127.0.0.1 still succeeded beside it and said "free".
  const asKepler = http.createServer((req, res) => res.end(JSON.stringify({ status: "ok", version: "0.7.0", subsystems: {} })));
  await new Promise((resolve) => asKepler.listen(0, resolve));
  t.after(() => asKepler.close());
  const dual = await report(fx, { port: asKepler.address().port, portProbe: null });
  assert.match(check(dual, "port").detail, /Kepler 0.7.0 is already answering/);
});

test("an invalid PORT in the environment is an error, not a crash", async (t) => {
  const fx = fixture(t);
  const r = await report(fx, { env: { BROWSER: fx.browser, PORT: "eighty" }, portProbe: null });
  assert.equal(check(r, "port").status, "error");
  assert.equal(r.port, null);
});

test("arguments: --json, --port and --root parse; anything else is refused clearly", () => {
  assert.deepEqual(parseDoctorArgs(["--json", "--port", "8099", "--root=/tmp/kepler"]),
    { json: true, help: false, port: 8099, root: "/tmp/kepler" });
  assert.deepEqual(parseDoctorArgs([]), { json: false, help: false, port: null, root: null });
  assert.throws(() => parseDoctorArgs(["--port", "0"]), /--port must be/);
  assert.throws(() => parseDoctorArgs(["--port"]), /--port needs a value/);
  assert.throws(() => parseDoctorArgs(["--wat"]), /unknown argument/);
});
