// The at-PC probe (core/atPc.js createIdleProbe): one PowerShell kept up that compiled GetLastInputInfo once, asked by
// number, one line an ask. A fake child process stands in for it here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { createIdleProbe, idleFromIoreg, askIoreg, getIdleSeconds } from "../../core/atPc.js";

// A child process as spawn gives one: each line the probe writes goes to onLine(line, child); the test answers with
// child.say(text), ends it with child.end(code, stderr).
function fakeChild(onLine) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new Writable({ write(chunk, _enc, cb) { for (const l of String(chunk).split("\n").filter(Boolean)) onLine(l, child); cb(); } });
  child.killed = false;
  child.say = (text) => child.stdout.write(text);
  child.end = (code, stderr = "") => { if (stderr) child.stderr.write(stderr); setImmediate(() => child.emit("close", code)); };
  child.kill = () => { child.killed = true; child.end(null); };
  return child;
}
// start for createIdleProbe: a new fake child each time, all of them kept.
function starter(onLine) {
  const started = [];
  const start = () => { const c = fakeChild(onLine); started.push(c); return c; };
  return { start, started };
}

test("one helper answers every ask, each by its number", async () => {
  const lines = [];
  const { start, started } = starter((n, c) => { lines.push(n); c.say(n === "2" ? `﻿${n} 7\r\n` : `${n} ${40 + Number(n)}\n`); });
  const probe = createIdleProbe({ start, timeoutMs: 1000 });
  assert.deepEqual([await probe.ask(), await probe.ask(), await probe.ask()], [41, 7, 43]);
  assert.deepEqual(lines, ["1", "2", "3"]);
  assert.equal(started.length, 1, "started once");
});

test("an answer that comes late is dropped, never taken for the next ask's", async () => {
  let late = null;
  const { start, started } = starter((n, c) => {
    if (n === "1") { late = () => c.say("1 999\n"); return; } // silent until the ask timed out
    if (n === "2") { late(); c.say("2 5\n"); return; }
  });
  const probe = createIdleProbe({ start, timeoutMs: 30 });
  await assert.rejects(probe.ask(), /timed out after 0.03 s/);
  assert.equal(await probe.ask(), 5);
  assert.equal(started.length, 1, "one silence, then an answer: kept");
});

test("an error or an answer that is no number fails the ask; the helper stays", async () => {
  const { start, started } = starter((n, c) => c.say(n === "1" ? "1 ERR Unable to find type [IdleTime].\n" : n === "2" ? "2 abc\n" : `${n} 12\n`));
  const probe = createIdleProbe({ start, timeoutMs: 1000 });
  await assert.rejects(probe.ask(), { message: "Unable to find type [IdleTime]." });
  await assert.rejects(probe.ask(), { message: "bad idle output: abc" });
  assert.equal(await probe.ask(), 12);
  assert.equal(started.length, 1);
});

test("a helper that ends fails its ask with why; the next ask starts a new one", async () => {
  const { start, started } = starter((n, c) => {
    if (started.length === 1) c.end(1, "Add-Type : Cannot add type. Compilation errors occurred.\r\nat line 2\r\n");
    else c.say(`${n} 3\n`);
  });
  const probe = createIdleProbe({ start, timeoutMs: 1000 });
  await assert.rejects(probe.ask(), { message: "the helper ended (exit 1): Add-Type : Cannot add type. Compilation errors occurred." });
  assert.equal(await probe.ask(), 3);
  assert.equal(started.length, 2);
});

test("a helper that cannot start fails the ask; the next ask tries again", async () => {
  const started = [];
  const start = () => {
    const failing = started.length === 0;
    const c = fakeChild((n) => { if (!failing) c.say(`${n} 0\n`); });
    started.push(c);
    if (failing) setImmediate(() => { c.emit("error", new Error("spawn powershell.exe ENOENT")); c.emit("close", -4058); });
    return c;
  };
  const probe = createIdleProbe({ start, timeoutMs: 1000 });
  await assert.rejects(probe.ask(), { message: "the helper failed: spawn powershell.exe ENOENT" });
  assert.equal(await probe.ask(), 0);
  assert.equal(started.length, 2);
});

test("a helper silent for two asks in a row is ended; the next ask starts a new one", async () => {
  const { start, started } = starter((n, c) => { if (started.length > 1) c.say(`${n} 60\n`); });
  const probe = createIdleProbe({ start, timeoutMs: 20 });
  await assert.rejects(probe.ask(), /timed out/);
  assert.equal(started[0].killed, false, "one silence: it may still be compiling");
  await assert.rejects(probe.ask(), /timed out/);
  assert.equal(started[0].killed, true, "two: ended");
  assert.equal(await probe.ask(), 60);
  assert.equal(started.length, 2);
});

// macOS: the HID system's idle time from ioreg (core/atPc.js askIoreg), a stand-in for execFile here.
const IOREG = `+-o IOHIDSystem  <class IOHIDSystem, id 0x100000123, registered, matched, active, busy 0 (0 ms), retain 20>
    {
      "HIDIdleTime" = 125400000000
      "HIDParameters" = {"HIDKeyRepeat"=83333333}
    }
`;

test("macOS: the idle seconds are ioreg's HIDIdleTime, nanoseconds rounded down", async () => {
  assert.equal(idleFromIoreg(IOREG), 125);
  assert.throws(() => idleFromIoreg("+-o IOHIDSystem\n    {\n    }\n"), /no HIDIdleTime/);
  const asked = [];
  const run = (file, args, opts, cb) => { asked.push([file, args, opts.timeout]); setImmediate(() => cb(null, IOREG)); };
  assert.equal(await askIoreg({ run, timeoutMs: 1000 }), 125);
  assert.deepEqual(asked, [["ioreg", ["-c", "IOHIDSystem", "-d", "4"], 1000]]);
  await assert.rejects(askIoreg({ run: (f, a, o, cb) => cb(Object.assign(new Error("Command failed"), { killed: true })), timeoutMs: 1000 }), { message: "timed out after 1 s" });
  await assert.rejects(askIoreg({ run: (f, a, o, cb) => cb(new Error("spawn ioreg ENOENT")) }), { message: "ioreg failed: spawn ioreg ENOENT" });
});

test("idle seconds: unknown off Windows and macOS; on macOS asked of ioreg once a minute, extrapolated between", async () => {
  assert.equal(await getIdleSeconds({ platform: "linux", ioreg: () => assert.fail("asked") }), null);
  let asks = 0;
  const ioreg = async () => { asks++; return 42; };
  assert.equal(await getIdleSeconds({ platform: "darwin", ioreg }), 42);
  assert.ok((await getIdleSeconds({ platform: "darwin", ioreg })) >= 42);
  assert.equal(asks, 1, "the cached answer");
});
