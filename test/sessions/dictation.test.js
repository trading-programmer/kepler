// Dictation in the session tab (assistant/dictation.js): the microphone's audio streams to the realtime transcription while
// the owner speaks, its pieces reach the tab as they come, and the stop returns the transcript the model settles on.
// The microphone and the socket are fakes here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createDictation, soxRecord } from "../../assistant/dictation.js";

function fakes() {
  const mic = { stream: new EventEmitter(), stopped: false, stop() { mic.stopped = true; setImmediate(() => mic.stream.emit("end")); } };
  const ws = {
    readyState: 1, sent: [],
    send(x) { ws.sent.push(JSON.parse(x)); },
    close() { ws.readyState = 3; ws.onclose?.(); },
    server(m) { ws.onmessage({ data: JSON.stringify(m) }); },
  };
  return { mic, ws, d: createDictation({ record: () => mic, connect: async () => ws }) };
}
const tick = () => new Promise((r) => setImmediate(r));
function tab(d) {
  const events = [];
  d.attach({ write(chunk) { const m = /^event: (\w+)\ndata: (.*)\n\n$/s.exec(chunk); if (m) events.push([m[1], JSON.parse(m[2])]); } });
  return events;
}

test("start answers once the microphone is live; the audio streams as it comes to the live model, at the API's 24 kHz", async () => {
  const { mic, ws, d } = fakes();
  const started = d.start();
  await tick();
  mic.stream.emit("data", Buffer.from([1, 2, 3, 4]));
  assert.deepEqual(await started, { recording: true });
  const input = ws.sent[0].session.audio.input;
  assert.equal(input.transcription.model, "gpt-live-transcribe");
  assert.equal(input.format.rate, 24000);
  assert.equal(input.turn_detection, null); // the stop commits; the model streams meanwhile
  assert.deepEqual(ws.sent[1], { type: "input_audio_buffer.append", audio: Buffer.from([1, 2, 3, 4]).toString("base64") });
  await assert.rejects(d.start(), (e) => e.status === 409);
  d.cancel();
});

test("a recorder that cannot start holds no next start: the socket is closed and the same reason comes again", async () => {
  const sockets = [];
  const d = createDictation({
    record: () => { throw Object.assign(new Error("dictation needs node-record-lpcm16"), { status: 503 }); },
    connect: async () => { const ws = { readyState: 1, send() {}, close() { ws.readyState = 3; ws.onclose?.(); } }; sockets.push(ws); return ws; },
  });
  await assert.rejects(d.start(), { status: 503 });
  await assert.rejects(d.start(), { status: 503 }, "not 409: nothing is recording");
  assert.deepEqual(sockets.map((ws) => ws.readyState), [3, 3]);
  assert.equal(d.recording(), false);
});

test("the pieces reach the tab as they come; the stop commits and returns the settled transcript", async () => {
  const { mic, ws, d } = fakes();
  const events = tab(d);
  const started = d.start();
  await tick();
  mic.stream.emit("data", Buffer.alloc(8));
  await started;
  ws.server({ type: "conversation.item.input_audio_transcription.delta", delta: " Prüf" });
  ws.server({ type: "conversation.item.input_audio_transcription.delta", delta: " bitte" });
  assert.deepEqual(events.filter(([e]) => e === "text").map(([, x]) => x.text), ["", "Prüf", "Prüf bitte"]);
  const stopping = d.stop();
  await tick(); await tick();
  assert.equal(mic.stopped, true);
  assert.deepEqual(ws.sent.at(-1), { type: "input_audio_buffer.commit" });
  ws.server({ type: "conversation.item.input_audio_transcription.completed", transcript: "Prüf bitte." });
  assert.deepEqual(await stopping, { text: "Prüf bitte." });
  assert.equal(ws.readyState, 3);
  assert.deepEqual(events.at(-1), ["end", { text: "Prüf bitte." }]);
});

test("a microphone that fails before any audio fails the start, and the socket is closed", async () => {
  const { mic, ws, d } = fakes();
  const started = d.start();
  await tick();
  mic.stream.emit("error", Object.assign(new Error("spawn sox ENOENT"), { code: "ENOENT" }));
  await assert.rejects(started, (e) => e.status === 500 && /SoX is not on PATH/.test(e.message));
  assert.equal(ws.readyState, 3);
  assert.equal(d.recording(), false);
});

test("a SoX that cannot start fails the start instead of ending Kepler: the recorder reports it on its process, not its stream", async () => {
  const proc = new EventEmitter(), stream = new EventEmitter();
  const lib = { record: () => ({ process: proc, stream: () => stream, stop() {} }) };
  const ws = { readyState: 1, send() {}, close() { ws.readyState = 3; ws.onclose?.(); } };
  const d = createDictation({ record: () => soxRecord(lib), connect: async () => ws });
  const started = d.start();
  await tick();
  setImmediate(() => proc.emit("error", Object.assign(new Error("spawn sox ENOENT"), { code: "ENOENT" }))); // as spawn does
  await assert.rejects(started, (e) => e.status === 500 && /SoX is not on PATH/.test(e.message));
  assert.equal(d.recording(), false);
});

test("stopping SoX on Windows ends its whole tree: Chocolatey's sox on PATH is a shim that starts the real one", () => {
  const rec = (log) => ({ record: () => ({ process: Object.assign(new EventEmitter(), { pid: 4242 }), stream: () => new EventEmitter(), stop: () => log.push("stop") }) });
  const killed = [], stopped = [];
  soxRecord(rec(stopped), { platform: "win32", killTree: (pid) => killed.push(pid) }).stop();
  assert.deepEqual(killed, [4242]);
  assert.deepEqual(stopped, []); // the recorder's own stop ends the shim only: the real sox recorded for hours (2026-11-01)
  soxRecord(rec(stopped), { platform: "linux", killTree: (pid) => killed.push(pid) }).stop();
  assert.deepEqual(stopped, ["stop"]);
  assert.deepEqual(killed, [4242]);
});

test("a start the tab stopped waiting for records nothing: it went live unseen and held the next start (2026-11-02)", async () => {
  const { mic, ws, d } = fakes();
  const gone = new AbortController();
  const started = d.start({ signal: gone.signal });
  await tick();
  gone.abort();
  mic.stream.emit("data", Buffer.alloc(8));
  await assert.rejects(started, (e) => e.status === 500 && /the tab stopped waiting/.test(e.message));
  assert.equal(mic.stopped, true);
  assert.equal(ws.readyState, 3);
  assert.equal(d.recording(), false);
});

test("one the time limit stopped, and nobody ended, holds the next start no longer", async () => {
  const mics = [], sockets = [];
  const d = createDictation({
    record: () => { const mic = { stream: new EventEmitter(), stops: 0, stop() { mic.stops++; setImmediate(() => mic.stream.emit("end")); } }; mics.push(mic); return mic; },
    connect: async () => { const ws = { readyState: 1, send() {}, close() { ws.readyState = 3; ws.onclose?.(); } }; sockets.push(ws); return ws; },
    maxMs: 20,
  });
  const live = async () => { const started = d.start(); await tick(); mics.at(-1).stream.emit("data", Buffer.alloc(8)); return started; };
  await live();
  await assert.rejects(d.start(), (e) => e.status === 409);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(mics[0].stops, 1);
  assert.deepEqual(await live(), { recording: true });
  assert.equal(sockets[0].readyState, 3);
  assert.equal(mics[0].stops, 1, "its SoX is not ended twice");
  d.cancel();
});

test("a stop while the socket still opens (a short F8 tap) records nothing: no SoX starts, the stop answers empty, the next start is free", async () => {
  // the review of 2026-12-19: the stop threw on the missing socket, and the start went on to open the microphone —
  // SoX recording to OpenAI until a restart, the time limit's halt finding it "stopped" already
  const mics = [], opens = [];
  const socket = () => { const ws = { readyState: 1, send() {}, close() { ws.readyState = 3; ws.onclose?.(); } }; return ws; };
  const d = createDictation({
    record: () => { const mic = { stream: new EventEmitter(), stop() {} }; mics.push(mic); return mic; },
    connect: () => new Promise((r) => { opens.push(r); }),
  });
  const started = d.start();
  await tick();
  assert.deepEqual(await d.stop(), { text: "" });
  const ws = socket();
  opens[0](ws);
  await assert.rejects(started, (e) => e.status === 409);
  assert.equal(mics.length, 0, "no microphone opened");
  assert.equal(ws.readyState, 3, "the socket that came late is closed");
  const again = d.start();
  await tick();
  opens[1](socket());
  await tick();
  mics.at(-1).stream.emit("data", Buffer.alloc(8));
  assert.deepEqual(await again, { recording: true });
  d.cancel();
});

test("cancel throws the recording away", async () => {
  const { mic, ws, d } = fakes();
  const events = tab(d);
  const started = d.start();
  await tick();
  mic.stream.emit("data", Buffer.alloc(8));
  await started;
  ws.server({ type: "conversation.item.input_audio_transcription.delta", delta: "egal" });
  d.cancel();
  assert.equal(ws.readyState, 3);
  assert.deepEqual(events.at(-1), ["end", { text: "" }]);
  assert.throws(() => d.cancel(), (e) => e.status === 409);
});

// Provider routing: read at each start; "local" runs the offline live transcription (assistant/sttLive.js), "openai"
// OpenAI's socket, each recording at its own rate.
function routed(choice) {
  const mic = { stream: new EventEmitter(), stop() { setImmediate(() => mic.stream.emit("end")); } };
  const seen = { rates: [], connects: 0, offline: 0, audio: [] };
  let handlers = null;
  const live = { rate: 16000, audio: (d) => seen.audio.push(d.length), settle: async () => "Offline text.", close() { seen.closed = true; } };
  const ws = { readyState: 1, sent: [], send(x) { ws.sent.push(JSON.parse(x)); }, close() { ws.readyState = 3; ws.onclose?.(); } };
  const d = createDictation({
    provider: () => choice.value,
    record: ({ rate }) => { seen.rates.push(rate); return mic; },
    connect: async () => { seen.connects++; return ws; },
    offline: async (h) => { seen.offline++; handlers = h; return live; },
  });
  const start = async () => { const s = d.start(); await tick(); mic.stream.emit("data", Buffer.alloc(8)); return s; };
  return { d, seen, start, ws, handlers: () => handlers };
}

test("with provider local the dictation is offline: no socket, the microphone at 16 kHz, the segments' text live, the settled text on stop", async () => {
  const choice = { value: "local" };
  const { d, seen, start, handlers } = routed(choice);
  const events = tab(d);
  assert.deepEqual(await start(), { recording: true });
  assert.deepEqual([seen.connects, seen.offline, seen.rates], [0, 1, [16000]]);
  assert.deepEqual(seen.audio, [8], "the audio goes to the offline transcription");
  handlers().onText("Ich glaube");
  handlers().onText("Ich glaube, wir sollten den Commit");
  assert.deepEqual(events.filter(([e]) => e === "text").map(([, x]) => x.text), ["", "Ich glaube", "Ich glaube, wir sollten den Commit"]);
  assert.deepEqual(await d.stop(), { text: "Offline text." });
  assert.deepEqual(events.at(-1), ["end", { text: "Offline text." }]);
});

test("with provider openai it streams to OpenAI at 24 kHz as before; the choice is read at each start", async () => {
  const choice = { value: "openai" };
  const { d, seen, start, ws } = routed(choice);
  await start();
  assert.deepEqual([seen.connects, seen.offline, seen.rates], [1, 0, [24000]]);
  assert.equal(ws.sent[0].type, "session.update");
  d.cancel();
  choice.value = "local";
  await start();
  assert.deepEqual([seen.connects, seen.offline, seen.rates], [1, 1, [24000, 16000]]);
  d.cancel();
  assert.equal(seen.closed, true, "cancel closes the offline transcription");
});

test("an offline transcription that cannot open fails the start and holds no next one; the microphone never opens", async () => {
  const opened = [];
  const d = createDictation({
    provider: () => "local",
    record: () => { opened.push(1); return { stream: new EventEmitter(), stop() {} }; },
    offline: async () => { throw Object.assign(new Error("The offline speech model is not downloaded"), { status: 500 }); },
  });
  await assert.rejects(d.start(), { status: 500, message: /not downloaded/ });
  await assert.rejects(d.start(), { status: 500 }, "not 409");
  assert.equal(opened.length, 0);
});

test("a start whose stop came while SoX started lets go of its own only: a dictation begun meanwhile keeps its microphone", async () => {
  // 2026-12-21 15:37: the stale start's finish() ran on whatever dictation was current — 0.26 s from a new one's
  const mics = [];
  const d = createDictation({
    provider: () => "local", offline: async () => ({ rate: 16000, audio() {}, settle: async () => "", close() {} }), liveWithinMs: 50,
    record: () => { const mic = { stream: new EventEmitter(), stops: 0, stop() { mic.stops++; setImmediate(() => mic.stream.emit("end")); } }; mics.push(mic); return mic; },
  });
  const stale = d.start();
  await tick();
  await tick();
  d.cancel();
  const fresh = d.start();
  await tick();
  await tick();
  mics[1].stream.emit("data", Buffer.alloc(8));
  assert.deepEqual(await fresh, { recording: true });
  await assert.rejects(stale, (e) => e.status === 409);
  assert.equal(mics[1].stops, 0, "the new dictation's microphone runs on");
  d.cancel();
  assert.equal(mics[1].stops, 1);
});

test("a start the tab gave up on while the offline model loaded opens no microphone, and holds no next start", async () => {
  // the review of 2026-12-22: a cold model load outlasted the tab's 20 s; SoX then opened the microphone unseen
  const opened = [];
  let loaded;
  const d = createDictation({
    provider: () => "local",
    offline: () => new Promise((r) => { loaded = () => r({ rate: 16000, audio() {}, settle: async () => "", close() {} }); }),
    record: () => { opened.push(1); return { stream: new EventEmitter(), stop() {} }; }, liveWithinMs: 50,
  });
  const tabGaveUp = new AbortController();
  const started = d.start({ signal: tabGaveUp.signal });
  await tick();
  tabGaveUp.abort();
  loaded();
  await assert.rejects(started, (e) => e.status === 409);
  assert.equal(opened.length, 0, "no microphone opened");
  const next = d.start();
  await tick();
  loaded();
  await tick();
  assert.equal(opened.length, 1, "the next start is free");
  d.cancel();
  await assert.rejects(next, (e) => e.status === 409);
});
