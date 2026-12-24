// Offline live dictation (assistant/sttLive.js): the segmenter on a stub VAD (a frame is speech when its samples are
// loud), the forced cut after 12 s of speech, the joining of segments (assistant/sttCorrect.js joinSegment), and one
// live transcription end to end on a fake engine. Made-up sentences only.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createSegmenter, openOfflineLive, segmentPauseMs, MAX_SEGMENT_MS } from "../../assistant/sttLive.js";
import { joinSegment } from "../../assistant/sttCorrect.js";
import { VAD_FRAME } from "../../assistant/sttLocal.js";

mock.method(console, "log", () => {});

const FRAME_MS = 32;
const vad = (frame) => frame[0] > 0.5;
// Audio from runs: [ms, speech?] → 16 kHz samples, 1 for speech, 0 for silence.
function audio(...runs) {
  const frames = runs.flatMap(([ms, speech]) => Array(Math.round(ms / FRAME_MS)).fill(speech ? 1 : 0));
  const out = new Float32Array(frames.length * VAD_FRAME);
  frames.forEach((v, i) => out.fill(v, i * VAD_FRAME, (i + 1) * VAD_FRAME));
  return out;
}
const frames = (seg) => seg.samples.length / VAD_FRAME;
function segmenter(opts = {}) {
  const segs = [];
  const s = createSegmenter({ vad, onSegment: (x) => segs.push(x), ...opts });
  return { s, segs };
}

test("a pause of segmentPauseMs ends a segment, with a pre-roll before the speech and a short tail after it", () => {
  const { s, segs } = segmenter({ pauseMs: 500 });
  s.push(audio([640, false], [960, true], [448, false]));
  assert.equal(segs.length, 0, "448 ms of quiet is no pause yet");
  s.push(audio([64, false]));
  assert.equal(segs.length, 1);
  assert.equal(segs[0].reason, "pause");
  // 10 frames of pre-roll + the first speech frame, 30 speech frames in all, 6 frames of tail
  assert.equal(frames(segs[0]), 10 + 30 + 6);
  assert.equal(segs[0].samples[0], 0);
  assert.equal(segs[0].samples[10 * VAD_FRAME], 1);
});

test("audio arrives in pieces of any length; two utterances are two segments", () => {
  const { s, segs } = segmenter({ pauseMs: 500 });
  const a = audio([320, false], [640, true], [800, false], [640, true], [800, false]);
  for (let off = 0; off < a.length; off += 777) s.push(a.subarray(off, off + 777));
  assert.deepEqual(segs.map((x) => x.reason), ["pause", "pause"]);
});

test("a click is no segment; a longer pause setting waits longer", () => {
  const { s, segs } = segmenter({ pauseMs: 800 });
  s.push(audio([320, false], [96, true], [1000, false]));
  assert.equal(segs.length, 0, "under 250 ms of speech");
  s.push(audio([640, true], [640, false]));
  assert.equal(segs.length, 0, "640 ms of quiet is no 800 ms pause");
  s.push(audio([192, false]));
  assert.equal(segs.length, 1);
});

test("speech without a pause is cut in its longest breath of the last 10 s, not in a later short one, and the rest goes on as the next segment", () => {
  const { s, segs } = segmenter({ pauseMs: 500 });
  // a breath of 320 ms some 6 s before the mark, a single quiet frame 1 s before it
  s.push(audio([320, false], [13_984, true], [320, false], [4992, true], [32, false], [2016, true], [640, false]));
  assert.deepEqual(segs.map((x) => x.reason), ["max", "pause"]);
  const first = frames(segs[0]) * FRAME_MS;
  assert.ok(first > 320 + 13_984 && first < 320 + 13_984 + 320, `cut at ${first} ms`);
  assert.equal(segs[0].samples.at(-1), 0, "the cut is in the quiet");
  assert.equal(segs[1].samples[0], 0, "and so is the start of the next one");
});

test("without a quiet frame the cut comes at the mark exactly; a short tail after it is still kept", () => {
  const { s, segs } = segmenter({ pauseMs: 500 });
  s.push(audio([MAX_SEGMENT_MS + 96, true], [640, false]));
  assert.deepEqual(segs.map((x) => x.reason), ["max", "pause"]);
  assert.equal(frames(segs[0]) * FRAME_MS, Math.ceil(MAX_SEGMENT_MS / FRAME_MS) * FRAME_MS);
});

test("the stop cuts an open segment where it is", () => {
  const { s, segs } = segmenter();
  s.push(audio([320, false], [640, true]));
  s.flush();
  assert.deepEqual(segs.map((x) => x.reason), ["stop"]);
  s.flush();
  assert.equal(segs.length, 1, "nothing open: nothing more");
});

test("the pause setting: 500 ms by default, at least 300", () => {
  assert.equal(segmentPauseMs({}), 500);
  assert.equal(segmentPauseMs({ voice: { stt: { segmentPauseMs: 700 } } }), 700);
  assert.throws(() => segmentPauseMs({ voice: { stt: { segmentPauseMs: 200 } } }), /at least 300/);
  assert.throws(() => segmentPauseMs({ voice: { stt: { segmentPauseMs: "fast" } } }), /at least 300/);
});

test("joining: a pause's period before a function word goes, and only that word is lower-cased", () => {
  assert.equal(joinSegment("Ich glaube, wir sollten.", "Den Commit erst morgen pushen.", "de"), "Ich glaube, wir sollten den Commit erst morgen pushen.");
  assert.equal(joinSegment("Wir pushen morgen.", "Weil Die Pipeline rot ist.", "de"), "Wir pushen morgen weil Die Pipeline rot ist.", "the noun-like word after it stays");
  assert.equal(joinSegment("Das Deployment läuft.", "Morgen prüfen wir es.", "de"), "Das Deployment läuft. Morgen prüfen wir es.", "no function word: two sentences");
  assert.equal(joinSegment("Das Deployment läuft.", "Sie sehen es morgen.", "de"), "Das Deployment läuft. Sie sehen es morgen.", "the polite Sie stays");
  assert.equal(joinSegment("We should wait.", "Because the build is red.", "en"), "We should wait because the build is red.");
  assert.equal(joinSegment("We should wait.", "I think so.", "en"), "We should wait. I think so.", "I stays");
  assert.equal(joinSegment("Is it red?", "And why?", "en"), "Is it red? And why?", "only a period");
  assert.equal(joinSegment("Well...", "And then.", "en"), "Well... And then.", "an ellipsis is no pause's period");
  assert.equal(joinSegment("", "Hello there.", "en"), "Hello there.");
  assert.equal(joinSegment("Hello.", "  ", "en"), "Hello.");
  assert.equal(joinSegment("Hello.", "And more.", "fr"), "Hello. And more.", "a language without a list joins as it is");
});

test("a live transcription: segments decoded as they end, the joined text after each, the last one on settle", async () => {
  const heard = [];
  const decoded = ["Ich glaube, wir sollten.", "Den Commit morgen pushen."];
  const engine = { warm: async () => {}, vad: () => ({ speech: vad }) };
  const live = await openOfflineLive({
    engine, pauseMs: 500, lang: "de",
    transcribe: async (samples) => { assert.ok(samples instanceof Float32Array); return decoded.shift(); },
    onText: (t) => heard.push(t), onError: (e) => assert.fail(e),
  });
  assert.equal(live.rate, 16000);
  // SoX's 16-bit samples, split mid-sample
  const pcm16 = (f) => { const b = Buffer.alloc(f.length * 2); f.forEach((v, i) => b.writeInt16LE(v ? 32000 : 0, i * 2)); return b; };
  const first = pcm16(audio([320, false], [640, true], [640, false]));
  live.audio(first.subarray(0, 1001));
  live.audio(first.subarray(1001));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(heard, ["Ich glaube, wir sollten."]);
  live.audio(pcm16(audio([640, true])));
  assert.equal(await live.settle(), "Ich glaube, wir sollten den Commit morgen pushen.");
  assert.equal(heard.length, 2);
});

test("a live transcription that cannot run here fails before any audio; a failed segment is said and the rest go on", async () => {
  await assert.rejects(openOfflineLive({ engine: { warm: async () => { throw new Error("The offline speech model is not downloaded"); } }, pauseMs: 500 }), /not downloaded/);
  const errors = [];
  let n = 0;
  const live = await openOfflineLive({
    engine: { warm: async () => {}, vad: () => ({ speech: vad }) }, pauseMs: 500, lang: "en",
    transcribe: async () => { if (n++ === 0) throw new Error("decode failed"); return "Still here."; },
    onText: () => {}, onError: (e) => errors.push(e),
  });
  const a = audio([320, false], [640, true], [640, false]);
  const pcm = Buffer.alloc(a.length * 2);
  a.forEach((v, i) => pcm.writeInt16LE(v ? 32000 : 0, i * 2));
  live.audio(pcm);
  live.audio(pcm);
  assert.equal(await live.settle(), "Still here.");
  assert.deepEqual(errors, ["Offline speech recognition: decode failed"]);
});
