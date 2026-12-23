// A voice that is a program (assistant/voiceProgram.js), here a small Node one spoken to as the real thing: its pieces as
// they come, a caller that leaves, what it says of itself, and its failures.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createVoiceProgram } from "../../assistant/voiceProgram.js";

const logs = [];
mock.method(console, "log", (...a) => logs.push(a.join(" ")));

// "slow" waits before its second piece for the stop, "hang" never answers, "boom" fails, "die" ends the program.
const SCRIPT = `
const out = (o, b = "") => { process.stdout.write(JSON.stringify(o) + "\\n"); if (b) process.stdout.write(b); };
const piece = (id, b) => out({ id, bytes: Buffer.byteLength(b) }, b);
process.stderr.write("loading\\n");
out({ ready: true });
let rest = "";
process.stdin.on("data", (d) => { rest += d; const lines = rest.split("\\n"); rest = lines.pop(); for (const l of lines) take(JSON.parse(l)); });
process.stdin.on("end", () => process.exit(0));
function take(m) {
  if (m.stop) { process.stderr.write("stopped " + m.stop + "\\n"); return; }
  if (m.stay) { process.stderr.write("stays\\n"); return; }
  if (m.text === "hang") return;
  if (m.text === "die") process.exit(3);
  if (m.text === "boom") return out({ id: m.id, error: "no memory" });
  if (m.text === "battery") { out({ away: "on battery" }); return out({ id: m.id, end: true }); }
  piece(m.id, "one\\n{" + m.text + (m.turn ? " in turn " + m.turn : "") + "}");
  if (m.text === "slow") return;
  piece(m.id, "zwei ü"); out({ id: m.id, end: true });
}`;
const program = (t, opts) => { const p = createVoiceProgram({ name: "big", command: [process.execPath, "-e", SCRIPT], ...opts }); t.after(() => p.stop()); return p; };
const until = async (ok) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(ok()); };

test("it is started when asked, says when it can speak, and its pieces come whole and in order", async (t) => {
  const p = program(t);
  assert.equal(p.absent(), "not running");
  await assert.rejects(p.parts("Hi").next(), /big is not running/);
  const ready = p.warm();
  assert.equal(p.absent(), "still loading");
  await ready;
  assert.equal(p.absent(), null);
  const [a, b] = await Promise.all(["Hallo", "Tschüss"].map((s) => Array.fromAsync(p.parts(s))));
  assert.deepEqual([a, b].map((x) => x.map(String)), [["one\n{Hallo}", "zwei ü"], ["one\n{Tschüss}", "zwei ü"]]);
  assert.equal(String((await Array.fromAsync(p.parts("Hi", 7)))[0]), "one\n{Hi in turn 7}");
  await until(() => logs.some((l) => l === "[tts] big: loading"));
});

test("a caller that leaves early stops the rest; it goes on with the next text", async (t) => {
  const p = program(t);
  await p.warm();
  for await (const piece of p.parts("slow")) { assert.equal(String(piece), "one\n{slow}"); break; }
  await until(() => logs.some((l) => l === "[tts] big: stopped 1"));
  assert.equal((await Array.fromAsync(p.parts("Weiter"))).length, 2);
});

test("asked to stay, one that runs hears it; one that does not is left alone", async (t) => {
  const p = program(t);
  p.stay();
  assert.equal(p.absent(), "not running");
  await p.warm();
  p.stay();
  await until(() => logs.some((l) => l === "[tts] big: stays"));
});

test("away, failed, hanging, ended: each is said, and after its end it is started again", async (t) => {
  const p = program(t, { firstPieceMs: 150 });
  await p.warm();
  assert.deepEqual(await Array.fromAsync(p.parts("battery")), []);
  assert.equal(p.absent(), "on battery");
  assert.equal((await Array.fromAsync(p.parts("Hi"))).length, 2); // asked all the same: nobody else is there
  p.stop();
  await p.warm();
  await assert.rejects(Array.fromAsync(p.parts("boom")), /big: no memory/);
  await assert.rejects(Array.fromAsync(p.parts("hang")), /said nothing within 0.15 s/);
  await until(() => p.absent() === "not running");
  await p.warm();
  await assert.rejects(Array.fromAsync(p.parts("die")), /big ended \(3\)/);
  assert.equal(p.absent(), "not running");
  await assert.rejects(createVoiceProgram({ name: "none", command: ["no-such-program-here"] }).warm(), /none did not start/);
});
