// The meeting-notes plugin: which app holds the microphone (Windows' consent store), the recorder's lines, whisper's
// transcript read back, the two tracks as one timeline, the glossary, the writer's answer, the meetings' store, and the
// setup's pinned downloads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { parseMicUse, holderOf } from "../../plugins/meeting-notes/lib/micWatch.js";
import { startRecorder, sealWav } from "../../plugins/meeting-notes/lib/recorder.js";
import { readTranscript, installState, setup, transcribe, MODELS, VAD, PROGRAM, modelPath } from "../../plugins/meeting-notes/lib/whisper.js";
import { timeline, transcriptText, glossary, parseNotes, notesMarkdown, systemPrompt } from "../../plugins/meeting-notes/lib/notes.js";
import { SCHEMA, createStore } from "../../plugins/meeting-notes/lib/store.js";
import { validateManifest } from "../../core/plugins.js";

const PLUGIN_DIR = path.resolve("plugins/meeting-notes");

// FILETIME of an ISO time, as reg query prints it.
const ft = (iso) => `0x${(BigInt(Date.parse(iso)) * 10000n + 116444736000000000n).toString(16)}`;
const REG = [
  "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone",
  "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\Microsoft.WindowsCamera_8wekyb3d8bbwe",
  "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\MSTeams_8wekyb3d8bbwe",
  `    LastUsedTimeStart    REG_QWORD    ${ft("2026-12-03T09:01:28Z")}`,
  "    LastUsedTimeStop    REG_QWORD    0x0",
  "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged",
  "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged\\C:#Program Files#Zoom#bin#Zoom.exe",
  `    LastUsedTimeStart    REG_QWORD    ${ft("2026-12-02T14:00:00Z")}`,
  `    LastUsedTimeStop    REG_QWORD    ${ft("2026-12-02T15:00:00Z")}`,
].join("\r\n");

test("the consent store tells which app holds the microphone, and since when", () => {
  const uses = parseMicUse(REG);
  assert.deepEqual(uses, [
    { app: "MSTeams", key: "MSTeams_8wekyb3d8bbwe", startedAt: "2026-12-03T09:01:28.000Z", inUse: true },
    { app: "Zoom.exe", key: "C:#Program Files#Zoom#bin#Zoom.exe", startedAt: "2026-12-02T14:00:00.000Z", inUse: false },
  ]);
  assert.equal(holderOf(uses, ["teams"])?.app, "MSTeams");
  assert.equal(holderOf(uses, ["Zoom"]), null, "Zoom let go of it");
  assert.equal(holderOf(uses, []), null, "no app watched: no offer");
  assert.equal(holderOf(uses, ["  "]), null);
});

// A child process as the recorder: its stdout lines, its stdin, its end.
function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.written = "";
  child.stdin = { end: (s) => { child.written += s; setImmediate(() => { child.say({ done: { mic: { seconds: 12 }, system: { seconds: 12 } } }); child.emit("close", 0); }); } };
  child.kill = () => child.emit("close", 1);
  child.say = (o) => child.stdout.emit("data", `${JSON.stringify(o)}\n`);
  return child;
}

test("the recorder answers once its devices are open, reports levels, and stops on a line", async () => {
  const child = fakeChild(), levels = [], exits = [];
  let args;
  const p = startRecorder({ dir: "C:/x", cache: "C:/x-cache", spawnImpl: (cmd, a) => { args = a; return child; }, onLevel: (l) => levels.push(l), onExit: (d) => exits.push(d) });
  assert.ok(args.includes("-Out") && args.includes("C:/x") && args[args.indexOf("-Role") + 1] === "2");
  assert.equal(args[args.indexOf("-Cache") + 1], "C:/x-cache", "its compiled code kept where the plugin says");
  child.say({ phase: "launched" });
  child.say({ phase: "loaded" });
  child.say({ started: { mic: { device: "Headset" }, system: { device: "Headphones" } } });
  const r = await p;
  assert.equal(r.started.mic.device, "Headset");
  assert.ok(Number.isInteger(r.readyMs) && r.readyMs >= 0, "how long it took to be ready, for the log");
  child.say({ level: { mic: -20, system: -35 } });
  assert.deepEqual(levels, [{ mic: -20, system: -35 }]);
  const done = await r.stop();
  assert.equal(child.written, "stop\n");
  assert.equal(done.mic.seconds, 12);
  assert.equal(exits.length, 1);
});

test("a recorder that ends before its devices open fails the start with its reason", async () => {
  const child = fakeChild();
  const p = startRecorder({ dir: "C:/x", spawnImpl: () => child });
  child.say({ done: { error: "Add-Type failed" } });
  child.emit("close", 1);
  await assert.rejects(p, /Add-Type failed/);
});

test("a recorder that does not open its devices in time is ended, and the error says how far it got", async () => {
  const stuck = fakeChild();
  const p = startRecorder({ dir: "C:/x", spawnImpl: () => stuck, startTimeoutMs: 60 });
  stuck.say({ phase: "launched" });
  await assert.rejects(p, /did not open the devices in 0 s \(it was launched after 0 s\)/);
  const mute = fakeChild();
  await assert.rejects(startRecorder({ dir: "C:/x", spawnImpl: () => mute, startTimeoutMs: 60 }), /\(PowerShell never answered\)/);
});

test("a WAV whose recorder died with Kepler gets its sizes from its length, whole samples; a finished one stays as it is", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-wav-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const head = (data) => {
    const h = Buffer.alloc(44);
    h.write("RIFF", 0, "ascii"); h.writeUInt32LE(36 + data, 4); h.write("WAVEfmt ", 8, "ascii"); h.writeUInt32LE(16, 16);
    h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16_000, 24); h.writeUInt32LE(32_000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
    h.write("data", 36, "ascii"); h.writeUInt32LE(data, 40);
    return h;
  };
  const cut = path.join(dir, "mic.wav"), done = path.join(dir, "system.wav");
  fs.writeFileSync(cut, Buffer.concat([head(0), Buffer.alloc(3201)])); // killed mid-sample: the header still says nothing
  fs.writeFileSync(done, Buffer.concat([head(3200), Buffer.alloc(3200)]));
  assert.equal(sealWav(cut), true);
  const h = fs.readFileSync(cut).subarray(0, 44);
  assert.deepEqual([h.readUInt32LE(4), h.readUInt32LE(40)], [36 + 3200, 3200]);
  assert.equal(sealWav(done), false);
  fs.writeFileSync(path.join(dir, "x.wav"), "not a wav at all, longer than forty-four bytes of header");
  assert.throws(() => sealWav(path.join(dir, "x.wav")), /no WAV of the recorder's/);
});

test("whisper's transcript: no-speech words and a segment repeated right after itself are left out", () => {
  const t = readTranscript({
    result: { language: "de" },
    transcription: [
      { offsets: { from: 0, to: 2000 }, text: " Guten Morgen zusammen." },
      { offsets: { from: 2000, to: 4000 }, text: " [Musik]" },
      { offsets: { from: 4000, to: 6000 }, text: " (Applaus) " },
      { offsets: { from: 6000, to: 8000 }, text: " Das heißt, wir mergen heute." },
      { offsets: { from: 8000, to: 10000 }, text: " Das heißt, wir mergen heute." },
      { offsets: { from: 10000, to: 11000 }, text: "  " },
    ],
  });
  assert.equal(t.language, "de");
  assert.deepEqual(t.segments.map((s) => s.text), ["Guten Morgen zusammen.", "Das heißt, wir mergen heute."]);
  assert.deepEqual(t.segments[1], { from: 6000, to: 8000, text: "Das heißt, wir mergen heute." });
});

test("the two tracks become one timeline: the owner from the microphone, everyone else from the call", () => {
  const lines = timeline({
    mic: [{ from: 1000, to: 3000, text: "Morning." }, { from: 4000, to: 6000, text: "I take the rollback test." }, { from: 30_000, to: 31_000, text: "Bye." }],
    system: [{ from: 6500, to: 9000, text: "Great, thanks." }, { from: 9500, to: 12_000, text: "Friday then." }],
  }, { me: "Sam" });
  assert.deepEqual(lines, [
    { at: 1000, who: "Sam", text: "Morning. I take the rollback test." },
    { at: 6500, who: "Others", text: "Great, thanks. Friday then." },
    { at: 30_000, who: "Sam", text: "Bye." },
  ]);
  assert.equal(transcriptText(lines), "[0:01] Sam: Morning. I take the rollback test.\n[0:06] Others: Great, thanks. Friday then.\n[0:30] Sam: Bye.");
  assert.equal(transcriptText([{ at: 3_725_000, who: "Others", text: "x" }]), "[1:02:05] Others: x");
});

test("the glossary: owner, assistant, invited people, the owner's words, the title — once each, within whisper's room", () => {
  assert.equal(glossary({ title: "Sprint planning", attendees: ["Dana Weiss", "Tom Berg", "dana weiss"], owner: "Sam Porter", assistant: "Nova", words: ["Kepler", "Atlas"] }),
    "Sam Porter, Nova, Dana Weiss, Tom Berg, Kepler, Atlas, Sprint planning.");
  assert.equal(glossary({}), "");
  const long = glossary({ attendees: Array.from({ length: 200 }, (_, i) => `Person Number ${i}`) });
  assert.ok(long.length <= 601, `${long.length} characters`);
});

test("the writer's answer is read back; one without a summary is refused", () => {
  const n = parseNotes(`Here are the notes:\n{"title":"Sprint planning","summary":"The team planned the sprint.","decisions":["Merge the timeout fix today.",""],
    "actions":[{"who":"Sam","what":"Run the rollback test","due":"Friday"},{"who":"","what":"Look into the flaky login test","due":null},{"who":"Tom"}],
    "questions":["Second storage account?"],"facts":["In the sprint planning on 2026-12-03 the team decided to merge the timeout fix."]}`);
  assert.equal(n.title, "Sprint planning");
  assert.deepEqual(n.decisions, ["Merge the timeout fix today."]);
  assert.deepEqual(n.actions, [{ who: "Sam", what: "Run the rollback test", due: "Friday" }, { who: null, what: "Look into the flaky login test", due: null }]);
  assert.equal(n.facts.length, 1);
  assert.throws(() => parseNotes('{"summary":""}'), /no summary/);
  assert.throws(() => parseNotes("I could not read the transcript."), /no JSON/);
  const md = notesMarkdown({ title: "Sprint planning", startedAt: "2026-12-03T09:00:00.000Z", state: "done", notes: n });
  assert.match(md, /^# Sprint planning\n2026-12-03 09:00 UTC\n\nThe team planned the sprint\./);
  assert.match(md, /## Action items\n- \*\*Sam\*\*: Run the rollback test \(Friday\)\n- Look into the flaky login test/);
  assert.match(systemPrompt({ owner: "Sam", assistant: "Kepler", language: "German" }), /in German/);
});

test("the store keeps a meeting from its recording to its notes, and its transcript only for its days", () => {
  const db = new Database(":memory:");
  db.exec(SCHEMA);
  const s = createStore(db);
  const id = s.create({ title: "Sprint planning", eventId: "ev1", attendees: ["Dana"], trigger: "MSTeams", startedAt: "2026-11-01T09:00:00.000Z", audioDir: "C:/a/1" });
  assert.equal(s.get(id).state, "recording");
  s.update(id, { state: "done", transcript: [{ at: 0, who: "Sam", text: "Hi" }], notes: { summary: "s", decisions: ["d"], actions: [], questions: [] }, doneAt: "2026-11-01T10:00:00.000Z", audioDir: null });
  const m = s.get(id);
  assert.deepEqual(m.attendees, ["Dana"]);
  assert.equal(m.notes.decisions[0], "d");
  assert.equal(m.audioDir, null);
  const listed = s.list(10)[0];
  assert.equal(listed.transcript, null, "the list leaves the transcripts out");
  assert.equal(listed.hasTranscript, true);
  assert.deepEqual(s.doneSince("2026-11-01T09:30:00.000Z").map((x) => x.id), [id]);
  assert.deepEqual(s.doneSince("2026-11-01T10:00:00.000Z"), []);
  assert.deepEqual(s.inStates(["done", "failed"]).map((x) => x.id), [id]);
  assert.equal(s.pruneTranscripts("2026-12-01T00:00:00.000Z"), 1);
  assert.equal(s.get(id).transcript, null);
  assert.ok(s.get(id).notes, "the notes stay");
  assert.equal(s.remove(id), 1);
});

test("the setup downloads only what is missing and keeps nothing that is not the pinned file", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mn-"));
  try {
    fs.mkdirSync(path.join(root, "bin", "Release"), { recursive: true });
    fs.writeFileSync(path.join(root, "bin", "Release", "whisper-cli.exe"), "");
    const st = installState(root, "base");
    assert.equal(st.ready, false);
    assert.deepEqual(st.missing.map((m) => m.what), ["the base model", "the voice detector"]);
    assert.equal(st.bytes, MODELS.base.size + VAD.size);
    assert.throws(() => installState(root, "huge"), /no whisper model/);
    // The notes' model and the live one in one setup, a model named twice listed once.
    assert.deepEqual(installState(root, ["small", "base", "small"]).missing.map((m) => m.what), ["the small model", "the base model", "the voice detector"]);

    // A download that is not the pinned file: refused, nothing left behind.
    const fakeFetch = async () => ({ ok: true, body: (async function* () { yield Buffer.from("not a model"); })() });
    await assert.rejects(setup(root, "base", { fetchImpl: fakeFetch }), /not the pinned file/);
    assert.equal(fs.existsSync(modelPath(root, "base")), false);
    assert.equal(fs.existsSync(`${modelPath(root, "base")}.part`), false);
    assert.equal(PROGRAM.sha256.length, 64);

    // The pinned bytes are kept (a model and the detector of this test's own, their sums pinned for it).
    const bytes = Buffer.from("a tiny model"), sum = createHash("sha256").update(bytes).digest("hex");
    const saved = { m: { ...MODELS.base }, v: { ...VAD } };
    Object.assign(MODELS.base, { sha256: sum, size: bytes.length });
    Object.assign(VAD, { sha256: sum, size: bytes.length });
    try {
      const progress = [];
      const ok = await setup(root, "base", { fetchImpl: async () => ({ ok: true, body: (async function* () { yield bytes; })() }), onProgress: (p) => progress.push(p) });
      assert.equal(ok.ready, true);
      assert.deepEqual(progress.at(-1), { done: bytes.length * 2, total: bytes.length * 2 });
    } finally { Object.assign(MODELS.base, saved.m); Object.assign(VAD, saved.v); }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("the manifest passes Kepler's checks", () => {
  const m = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, "plugin.json"), "utf8"));
  assert.doesNotThrow(() => validateManifest(m, PLUGIN_DIR));
  assert.deepEqual(m.platforms, ["win32"]);
});

test("a recording of any length is transcribed: its time limit goes to the program as whole milliseconds", async (t) => {
  // 2026-12-08: a meeting's limit (its seconds × 3000) had a fraction, and spawn refused it — every retry the same
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-whisper-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  await assert.rejects(transcribe({ root, model: "base", files: [], timeoutMs: 250.8125 }), (e) => e.code !== "ERR_OUT_OF_RANGE");
});
