// The offline speech model's download (assistant/sttModel.js) with a fetch of the test's own: pinned files streamed,
// checked and kept, progress counted, the marker last; a wrong file, a refused or stalled download leaving nothing
// behind; files already there not fetched again; removal. A small made-up model in a temp folder, no network.
import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPace, createSttModel } from "../../assistant/sttModel.js";

mock.method(console, "log", () => {});
mock.method(console, "warn", () => {});

const root = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-stt-model-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const CONTENT = { "tokens.txt": Buffer.from("▁the 0\n▁stop 1\n"), "encoder.onnx": Buffer.alloc(50_000, 7), "decoder.onnx": Buffer.from("decoder"), "joiner.onnx": Buffer.from("joiner") };
const spec = (file) => ({ file, size: CONTENT[file].length, sha256: createHash("sha256").update(CONTENT[file]).digest("hex") });
const MODEL = {
  name: "Test model", folder: "test-model", revision: "r1", base: "https://models.example.com/r1",
  files: { tokens: spec("tokens.txt"), joiner: spec("joiner.onnx"), decoder: spec("decoder.onnx"), encoder: spec("encoder.onnx") },
};
const TOTAL = Object.values(CONTENT).reduce((t, b) => t + b.length, 0);

// A fetch serving CONTENT in chunks (served[file] overrides one), counting what was asked; its body ends with an error
// when the signal aborts, as a real one does.
function fakeFetch({ served = {}, status = {}, stall = new Set() } = {}) {
  const asked = [];
  const fetchImpl = async (url, { signal } = {}) => {
    const file = url.split("/").pop();
    asked.push(file);
    if (status[file]) return new Response("nope", { status: status[file], statusText: "Not Found" });
    const bytes = served[file] ?? CONTENT[file];
    const body = new ReadableStream({
      start(c) {
        signal?.addEventListener("abort", () => c.error(new Error("aborted")));
        for (let i = 0; i < bytes.length; i += 16_384) c.enqueue(bytes.subarray(i, i + 16_384));
        if (!stall.has(file)) c.close();
      },
    });
    return new Response(body, { status: 200 });
  };
  return { fetchImpl, asked };
}

let n = 0;
const fresh = (opts) => createSttModel({ dir: path.join(root, String(++n)), model: MODEL, ...opts });

test("absent, then downloaded with its progress, checked, and whole", async () => {
  const { fetchImpl, asked } = fakeFetch();
  const m = fresh({ fetchImpl });
  assert.deepEqual(m.status(), { name: "Test model", state: "absent", done: 0, total: TOTAL, error: null });
  assert.throws(() => m.paths(), /not downloaded/);
  const running = m.download();
  assert.equal(m.download(), running, "a second click answers the download running");
  const { state, quiet } = m.status();
  assert.deepEqual([state, quiet], ["downloading", 0]);
  const s = await running;
  assert.equal(s.state, "ready");
  assert.equal(s.done, s.total);
  assert.deepEqual(asked, ["tokens.txt", "joiner.onnx", "decoder.onnx", "encoder.onnx"], "smallest first");
  const p = m.paths();
  assert.deepEqual(Object.keys(p).sort(), ["decoder", "encoder", "joiner", "tokens"]);
  assert.deepEqual(fs.readFileSync(p.encoder), CONTENT["encoder.onnx"]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(m.folder, "verified.json"), "utf8")).revision, "r1");
  assert.ok(!fs.readdirSync(m.folder).some((f) => f.endsWith(".part")));
  assert.equal((await m.download()).state, "ready", "whole: nothing to do");
  assert.equal(asked.length, 4);
});

test("how a download goes: its speed over the last ten seconds, the time left at it, and for how long nothing has come", () => {
  let t = 0;
  const pace = createPace(() => t);
  assert.deepEqual(pace.read(1000), { rate: null, left: null, quiet: 0 }, "no speed out of the first moments");
  for (; t < 20_000; t += 500) pace.add(500);          // 1000 a second …
  for (; t < 30_000; t += 500) pace.add(50);           // … then a tenth of it
  assert.deepEqual(pace.read(1000), { rate: 95, left: 11, quiet: 0 });
  t += 12_000;
  assert.deepEqual(pace.read(1000), { rate: 0, left: null, quiet: 12 });
});

test("a file that is not the pinned one is not kept, and the download fails saying so", async () => {
  const { fetchImpl } = fakeFetch({ served: { "decoder.onnx": Buffer.from("tampered") } });
  const m = fresh({ fetchImpl });
  await assert.rejects(m.download(), /decoder\.onnx: the download is not the pinned file/);
  const s = m.status();
  assert.equal(s.state, "failed");
  assert.match(s.error, /not the pinned file/);
  assert.ok(!fs.existsSync(path.join(m.folder, "decoder.onnx")) && !fs.existsSync(path.join(m.folder, "decoder.onnx.part")));
  assert.throws(() => m.paths(), /not downloaded/);
});

test("a refused download fails with the server's status", async () => {
  const m = fresh({ fetchImpl: fakeFetch({ status: { "tokens.txt": 404 } }).fetchImpl });
  await assert.rejects(m.download(), /tokens\.txt from models\.example\.com: HTTP 404 Not Found/);
  assert.equal(m.status().state, "failed");
});

test("a stalled download is given up, its part removed", async () => {
  const m = fresh({ fetchImpl: fakeFetch({ stall: new Set(["joiner.onnx"]) }).fetchImpl, stallMs: 100 });
  await assert.rejects(m.download(), /joiner\.onnx from models\.example\.com: no data for/);
  assert.ok(!fs.existsSync(path.join(m.folder, "joiner.onnx.part")));
});

test("files already there and pinned are not fetched again; a wrong one is", async () => {
  const dir = path.join(root, "copied");
  const folder = path.join(dir, MODEL.folder);
  fs.mkdirSync(folder, { recursive: true });
  for (const f of ["tokens.txt", "encoder.onnx", "joiner.onnx"]) fs.writeFileSync(path.join(folder, f), CONTENT[f]);
  fs.writeFileSync(path.join(folder, "decoder.onnx"), "decoded"); // the pinned size, other bytes
  const { fetchImpl, asked } = fakeFetch();
  const m = createSttModel({ dir, model: MODEL, fetchImpl });
  assert.equal(m.status().state, "absent", "no marker: not checked yet");
  assert.equal((await m.download()).state, "ready");
  assert.deepEqual(asked, ["decoder.onnx"]);
});

test("removed: gone, absent again; not while it downloads", async () => {
  const { fetchImpl } = fakeFetch({ stall: new Set(["encoder.onnx"]) });
  const m = fresh({ fetchImpl, stallMs: 300 });
  const running = m.download().catch(() => {});
  await assert.rejects(m.remove(), (e) => e.status === 409 && /downloading/.test(e.message));
  await running;
  const done = fresh({ fetchImpl: fakeFetch().fetchImpl });
  await done.download();
  assert.equal((await done.remove()).state, "absent");
  assert.ok(!fs.existsSync(done.folder));
});

test("a file with its own url comes from there; a set downloaded before that file was added lacks only it", async () => {
  const vad = Buffer.from("silero");
  const WITH_VAD = { ...MODEL, files: { ...MODEL.files, vad: { file: "vad.onnx", size: vad.length, sha256: createHash("sha256").update(vad).digest("hex"), url: "https://vad.example.org/pinned/vad.onnx" } } };
  const dir = path.join(root, "upgraded");
  const old = createSttModel({ dir, model: MODEL, fetchImpl: fakeFetch().fetchImpl });
  await old.download();
  const urls = [];
  const m = createSttModel({ dir, model: WITH_VAD, fetchImpl: async (url) => { urls.push(url); return new Response(vad); } });
  assert.equal(m.status().state, "absent");
  assert.equal(m.missingBytes(), vad.length);
  assert.equal((await m.download()).state, "ready");
  assert.deepEqual(urls, ["https://vad.example.org/pinned/vad.onnx"]);
  assert.equal(m.missingBytes(), 0);
  assert.equal(path.basename(m.paths().vad), "vad.onnx");
});

test("a part file that cannot be written fails the download, never Kepler: a disk full, a file a scanner holds", async () => {
  // the review of 2026-12-22: the part's write stream had no error handler — an open or write error was an uncaught
  // exception, and app.js ends the process on one
  const m = fresh({ fetchImpl: fakeFetch().fetchImpl });
  fs.mkdirSync(path.join(m.folder, "tokens.txt.part"), { recursive: true }); // opened as a file it fails (EISDIR)
  await assert.rejects(m.download(), /tokens\.txt/);
  assert.equal(m.status().state, "failed");
});
