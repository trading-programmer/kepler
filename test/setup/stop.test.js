// `npm run stop` (scripts/stop.js): the supervisor and what it runs, by the pids it keeps; with --any a console's Kepler
// on the port too — each only while its command line is still Kepler's. Windows by taskkill, elsewhere by SIGTERM, the
// supervisor's to the process group it leads. The system's tools are stand-ins here: nothing is ended.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stopKepler, listening, commandLines } from "../../scripts/stop.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-stop-"));
const pidFile = path.join(dir, "supervisor.pid");
const voicePidFile = path.join(dir, "kepler-voice.pid");
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// A POSIX system: ps knows `procs` (pid → command line), lsof lists `listeners`; kill records, and throws ESRCH for a
// group nobody leads (`leaders`) or a pid that is gone.
function posix({ procs = {}, listeners = [], leaders = [] } = {}) {
  const ran = [], killed = [];
  const run = (file, args) => {
    ran.push([file, ...args]);
    if (file === "lsof") { if (!listeners.length) throw Object.assign(new Error("Command failed: lsof"), { status: 1 }); return `${listeners.join("\n")}\n`; }
    if (file === "ps") {
      const asked = args.at(-1).split(",").map(Number);
      const out = asked.filter((p) => procs[p]).map((p) => `  ${p} ${procs[p]}\n`).join("");
      if (asked.some((p) => !procs[p])) throw Object.assign(new Error("Command failed: ps"), { status: 1, stdout: out });
      return out;
    }
    throw new Error(`unexpected ${file}`);
  };
  const kill = (pid, signal) => {
    const gone = pid < 0 ? !leaders.includes(-pid) : !procs[pid];
    if (gone) throw Object.assign(new Error(`kill ESRCH`), { code: "ESRCH" });
    killed.push([pid, signal]);
  };
  return { sys: { platform: "darwin", run, kill }, ran, killed };
}
const writePids = (pids) => fs.writeFileSync(pidFile, JSON.stringify(pids));

test("macOS: the supervisor's process group gets SIGTERM, then the server; the pid file goes", () => {
  writePids({ supervisor: 4100, server: 4101, voice: null });
  const { sys, ran, killed } = posix({ procs: { 4100: "/opt/node/bin/node /Users/alex/code/kepler/scripts/supervise.js", 4101: "/opt/node/bin/node server.js" }, leaders: [4100] });
  const said = [];
  stopKepler({ pidFile, voicePidFile, sys, log: (l) => said.push(l) });
  assert.deepEqual(ran, [["ps", "-o", "pid=,args=", "-p", "4100,4101"]]);
  assert.deepEqual(killed, [[-4100, "SIGTERM"], [4101, "SIGTERM"]]);
  assert.deepEqual(said, ["stopped supervisor (pid 4100)", "stopped server (pid 4101)"]);
  assert.equal(fs.existsSync(pidFile), false);
});

test("a supervisor started from a console leads no group: it alone gets SIGTERM", () => {
  writePids({ supervisor: 4200, server: 4201, voice: null });
  const { sys, killed } = posix({ procs: { 4200: "node scripts/supervise.js", 4201: "node server.js" } });
  stopKepler({ pidFile, voicePidFile, sys, log: () => {} });
  assert.deepEqual(killed, [[4200, "SIGTERM"], [4201, "SIGTERM"]]);
});

test("a pid the system handed on, or one gone, is left alone", () => {
  writePids({ supervisor: 4300, server: 4301, voice: null });
  const { sys, killed } = posix({ procs: { 4300: "/usr/bin/vim notes.md" } });
  const said = [];
  stopKepler({ pidFile, voicePidFile, sys, log: (l) => said.push(l) });
  assert.deepEqual(killed, []);
  assert.deepEqual(said, ["supervisor (pid 4300) not running", "server (pid 4301) not running"]);
});

test("--any: a console's server on the port, not another program there", () => {
  const { sys, killed } = posix({ procs: { 4401: "node server.js", 4402: "python3 -m http.server 8081" }, listeners: [4401, 4402] });
  const said = [];
  stopKepler({ any: true, port: 8081, pidFile, voicePidFile, sys, log: (l) => said.push(l) });
  assert.deepEqual(killed, [[4401, "SIGTERM"]]);
  assert.deepEqual(said, ["stopped port 8081 (pid 4401)", "port 8081 (pid 4402) not running"]);
  assert.deepEqual(listening(8081, posix().sys), [], "nothing listens: lsof exits 1");
  stopKepler({ any: true, pidFile, voicePidFile, sys: posix().sys, log: (l) => said.push(l) });
  assert.equal(said.at(-1), "no Kepler to stop");
});

test("Windows as before: netstat, one PowerShell for the command lines, taskkill — the voice companion with its tree", () => {
  writePids({ supervisor: 500, server: 501, voice: 502 });
  const ran = [];
  const run = (file, args) => {
    ran.push([file, ...args]);
    if (file === "powershell") return "500\tnode scripts\\supervise.js\r\n501\tnode server.js\r\n502\tnode assistant\\voiceCompanion.js\r\n";
    if (file === "taskkill") return "";
    throw new Error(`unexpected ${file}`);
  };
  stopKepler({ pidFile, voicePidFile, sys: { platform: "win32", run, kill: () => assert.fail("no signals on Windows") }, log: () => {} });
  assert.deepEqual(ran.filter(([f]) => f === "taskkill"), [["taskkill", "/F", "/PID", "500"], ["taskkill", "/F", "/PID", "501"], ["taskkill", "/F", "/T", "/PID", "502"]]);
  const netstat = "  TCP    0.0.0.0:8081    0.0.0.0:0    LISTENING    501\r\n  TCP    0.0.0.0:18081   0.0.0.0:0    LISTENING    777\r\n";
  assert.deepEqual(listening(8081, { platform: "win32", run: () => netstat }), [501]);
  assert.deepEqual(commandLines([], { platform: "win32", run: () => assert.fail("asked") }), new Map());
});
