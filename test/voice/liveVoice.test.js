// The live voices' installation (assistant/liveVoice.js) with a fake card, installer and engine: what it asks of the
// computer, its steps in order, a scanner in the way, a failure that says why, and the voices that come along.
import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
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
