// The live voices' installation (assistant/liveVoice.js) with a fake card, installer and engine: what it asks of the
// computer, its steps in order, a scanner in the way, a failure that says why, and the voices that come along.
import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLiveVoice, invented } from "../../assistant/liveVoice.js";

mock.method(console, "log", () => {});
mock.method(console, "warn", () => {});
const root = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-live-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const card = (out, error = null) => (cmd, args, opts, done) => done(error, out);

test("what it needs: an Nvidia card with 6 GB, on Windows or Linux", () => {
  const ask = (o) => { const l = createLiveVoice({ dir: path.join(root, "none"), arch: "x64", platform: "linux", ...o }); l.support(); return l.support(); };
  assert.deepEqual(ask({ run: card("NVIDIA GeForce RTX 4050 Laptop GPU, 6141\n") }), { ok: true, detail: "NVIDIA GeForce RTX 4050 Laptop GPU" });
  assert.match(ask({ run: card("Old one, 4096") }).detail, /Old one has 4 GB: a live voice needs a card with 6 GB/);
  assert.match(ask({ run: card("", new Error("ENOENT")) }).detail, /No Nvidia card/);
  assert.equal(ask({ platform: "darwin" }).ok, false);
  const l = createLiveVoice({ dir: path.join(root, "none"), arch: "x64", platform: "linux", run: () => {} });
  assert.equal(l.support().ok, null); // the card has not answered yet
  assert.equal(l.status().state, "absent");
  assert.match(l.problem(), /not installed yet/);
});

test("a full disk, or a download that is not the pinned file, ends the installation, and it says why", async () => {
  const disk = (gb) => async () => ({ bavail: gb * 1e6, bsize: 1000 });
  const full = createLiveVoice({ dir: path.join(root, "full"), arch: "x64", platform: "linux", run: card("Card, 8192"), statfs: disk(9), spawnImpl: () => assert.fail("nothing runs") });
  await assert.rejects(full.install(), /about 13 GB needed, 9 GB free/);
  const l = createLiveVoice({ dir: path.join(root, "bad"), arch: "x64", platform: "linux", run: card("Card, 8192"), statfs: disk(100), fetchImpl: async () => new Response("not uv"), spawnImpl: () => assert.fail("nothing runs") });
  await assert.rejects(l.install(), /not the pinned file/);
  assert.deepEqual([l.status().state, /uv-x86_64/.test(l.status().error)], ["failed", true]);
});

test("the voices that come along: each an example here with its words, in English and German", () => {
  const all = invented();
  assert.deepEqual([...new Set(all.map((v) => v.language))].sort(), ["de", "en"]);
  assert.equal(new Set(all.map((v) => v.id)).size, all.length);
  for (const v of all) { assert.ok(v.words && v.label); assert.equal(fs.readFileSync(v.sound).toString("latin1", 0, 4), "fLaC"); }
});

test("kept ready: started on mains alone, told to stay while it runs, and one that does not start is left alone for a while", async () => {
  let power = "battery", state = "not running", fails = false;
  const did = [];
  const engine = { absent: () => state, stay: () => did.push("stay"), warm: async () => { did.push("warm"); if (fails) throw new Error("no memory"); state = null; } };
  const l = createLiveVoice({ dir: path.join(root, "keep"), arch: "x64", platform: "linux", run: (cmd, args, opts, done) => done(null, `${power}\n`), programImpl: () => engine });
  const min = 60_000;
  await l.keep(0);
  assert.deepEqual(did, []); // on battery
  power = "mains";
  await l.keep(min);
  await l.keep(2 * min);
  assert.deepEqual(did, ["warm", "stay"]);
  state = "not running";
  fails = true;
  await assert.rejects(l.keep(3 * min), /no memory/);
  await l.keep(4 * min);
  assert.deepEqual(did, ["warm", "stay", "warm"]);
  fails = false;
  await l.keep(18 * min);
  assert.deepEqual(did, ["warm", "stay", "warm", "warm"]);
});

test("while it is installed: how far the whole of it is, read off the disk while its installer says nothing", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const dir = path.join(root, "far"), GB = 1e9;
  let free = 100 * GB, ran;
  const running = new Promise((ok) => { ran = ok; });
  const model = (m) => ({ status: () => ({ state: "absent", done: 0, total: 5 * GB }), download: async () => {}, folder: path.join(dir, m.folder) });
  const spawnImpl = (cmd, args) => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); if (args[1] === "sync") ran(c); else setImmediate(() => c.emit("close", 0)); return c; };
  const l = createLiveVoice({ dir, arch: "x64", platform: "linux", run: card("Card, 8192"), statfs: async () => ({ bavail: free / 1000, bsize: 1000 }), spawnImpl, modelImpl: ({ model: m }) => model(m), programImpl: () => ({ warm: async () => { throw new Error("no memory"); } }) });
  const over = assert.rejects(l.install(), /no memory/), sync = await running;
  const look = async () => { t.mock.timers.tick(1000); await new Promise(setImmediate); return l.status(); };
  assert.deepEqual([l.status().state, l.status().step, l.status().done], ["installing", "packages", 0]);
  free -= 4 * GB;
  const half = await look();
  assert.ok(half.done > 0 && half.done < half.total / 2, `${half.done} of ${half.total}`);
  free += GB; // something else gave the disk back a bit
  assert.equal((await look()).done, half.done, "never backwards");
  free -= 50 * GB;
  assert.ok((await look()).done < 4 * GB, "not done before the installer says so");
  sync.emit("close", 0);
  await over;
  assert.equal(l.status().state, "failed");
});
