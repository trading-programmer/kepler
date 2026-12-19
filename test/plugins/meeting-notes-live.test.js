// The meeting-notes plugin's "assistant live": the pieces cut from the growing WAVs, the live transcriber, the spoken
// command, both stages of a remark read back, the message-draft rule, and the pinned cards reaching the notes. Whisper,
// the models and the chat agent are fakes: no network, no audio device.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { RATE, readPcm, samplesIn, writeWav, findCut, dropOverlap } from "../../plugins/meeting-notes/lib/cutter.js";
import { createLiveTranscriber } from "../../plugins/meeting-notes/lib/liveTranscriber.js";
import { createFullSpeed } from "../../plugins/meeting-notes/lib/fullSpeed.js";
import { createWhisperServer, readServerReply } from "../../plugins/meeting-notes/lib/whisperServer.js";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { detectCommand, editDistance, parseRemark, parseChecked, parseCommandResult, parseSent, agentOptions, MESSAGE_TOOLS } from "../../plugins/meeting-notes/lib/live.js";
import { createLiveSession } from "../../plugins/meeting-notes/lib/liveSession.js";
import { question, systemPrompt, notesMarkdown } from "../../plugins/meeting-notes/lib/notes.js";
import { SCHEMA, SCHEMA_PINS, createStore } from "../../plugins/meeting-notes/lib/store.js";

// ── synthetic audio: a 440 Hz tone at a level (speech, for the energy detector) and digital silence ──
const tone = (ms, db = -20) => {
  const n = Math.round((ms * RATE) / 1000), a = Math.SQRT2 * 10 ** (db / 20) * 32767, out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.round(a * Math.sin((2 * Math.PI * 440 * i) / RATE));
  return out;
};
const hush = (ms) => new Int16Array(Math.round((ms * RATE) / 1000));
const join = (...parts) => { const out = new Int16Array(parts.reduce((a, p) => a + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const at = (ms) => Math.round((ms * RATE) / 1000);
const FRAME = RATE / 50;

// The recorder's file while it records: the header still says no data.
function growingWav(file, samples) {
  writeWav(file, samples);
  const fd = fs.openSync(file, "r+");
  const zero = Buffer.alloc(4);
  fs.writeSync(fd, zero, 0, 4, 40);
  fs.closeSync(fd);
}

test("a piece ends in the middle of the first speech pause after 8 s; a pause before that does not count", () => {
  const s = join(tone(4_000), hush(700), tone(5_300), hush(700), tone(7_000));
  const c = findCut(s);
  const pauseFrame = at(10_000) / FRAME; // the second pause starts at 10 s
  assert.deepEqual(c, { end: (pauseFrame + 12) * FRAME, next: (pauseFrame + 12) * FRAME, overlap: false, silent: false });
  assert.equal(findCut(tone(7_000)), null, "too early to say");
  assert.equal(findCut(tone(15_000)), null, "no pause yet, and 20 s not reached: wait");
});

test("talking on without a pause: cut by 20 s at the quietest moment, the next piece reaching 1.5 s back", () => {
  const s = join(tone(13_000), tone(200, -40), tone(7_800));
  const c = findCut(s);
  const dip = at(13_000) / FRAME;
  assert.equal(c.end, (dip + 5) * FRAME, "the middle of the quietest 200 ms");
  assert.equal(c.next, c.end - at(1500));
  assert.equal(c.overlap, true);
  assert.equal(c.silent, false);
});

test("the recording's end takes the rest as it is; a stretch of silence needs no recognizer", () => {
  assert.deepEqual(findCut(tone(12_000), { final: true }), { end: at(12_000), next: at(12_000), overlap: false, silent: false });
  assert.equal(findCut(new Int16Array(0), { final: true }), null);
  assert.equal(findCut(hush(25_000)).silent, true);
});

test("the words an overlapping piece repeats are dropped, a half-heard first word with them", () => {
  assert.equal(dropOverlap("so we ship the release on Friday", "on Friday and then we test it"), "and then we test it");
  assert.equal(dropOverlap("so we ship the release on Friday", "lease on Friday, and then we test it"), "and then we test it");
  assert.equal(dropOverlap("so we ship the release on Fri-", "release on Friday and then"), "Friday and then", "the word the cut halved comes whole in the later piece");
  assert.equal(dropOverlap("wir machen das und", "und dann testen wir"), "und dann testen wir", "one short word repeats on its own");
  assert.equal(dropOverlap("nothing in common here", "completely different words"), "completely different words");
  assert.equal(dropOverlap("", "first piece"), "first piece");
});

test("the growing WAV is read from its length: a half-written sample waits, a missing file is empty", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-live-pcm-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "mic.wav"), s = tone(1000);
  growingWav(file, s);
  fs.appendFileSync(file, Buffer.from([7])); // the recorder is in the middle of a sample
  assert.equal(samplesIn(file), s.length);
  assert.deepEqual(Array.from(readPcm(file, 0)), Array.from(s));
  assert.deepEqual(Array.from(readPcm(file, 400, 100)), Array.from(s.subarray(400, 500)));
  assert.equal(readPcm(path.join(dir, "system.wav"), 0).length, 0);
  assert.equal(samplesIn(path.join(dir, "system.wav")), 0);
});

// A whisper of the test's own: each piece's segments by its file's name.
function fakeWhisper(byName) {
  const calls = [];
  const transcribe = async (files) => {
    calls.push(files.map((f) => path.basename(f)));
    for (const f of files) assert.ok(fs.existsSync(f), `${f} was written for whisper`);
    return Object.fromEntries(files.map((f) => [f, { segments: byName[path.basename(f)] ?? [] }]));
  };
  return { calls, transcribe };
}

test("the live transcriber cuts each track at its own pauses, skips silence, and gives lines in the meeting's time", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-live-tr-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  growingWav(path.join(dir, "mic.wav"), join(tone(10_000), hush(700), tone(3_300)));
  growingWav(path.join(dir, "system.wav"), hush(14_000)); // nobody else spoke
  const w = fakeWhisper({
    "mic-1.wav": [{ from: 1000, to: 3000, text: "Morning." }, { from: 4000, to: 6000, text: "Let's start." }, { from: 8_600, to: 9_800, text: "The budget first." }],
    "mic-2.wav": [{ from: 500, to: 2500, text: "Any questions?" }],
  });
  const got = [], errors = [];
  const tr = createLiveTranscriber({ dir, work: path.join(dir, "live"), transcribe: w.transcribe, onLines: (l) => got.push(...l), onError: (e) => errors.push(e), lookbackMs: 600_000, tickMs: 60_000 });
  tr.start();
  await tr.finish();
  assert.deepEqual(errors, []);
  assert.deepEqual(w.calls.flat(), ["mic-1.wav", "mic-2.wav"], "the silent loopback went to no recognizer");
  const cut = ((at(10_000) / FRAME) + 12) * FRAME * 1000 / RATE;
  assert.deepEqual(got, [
    { at: 1000, to: 6000, who: "You", text: "Morning. Let's start.", track: "mic" },
    { at: 8_600, to: 9_800, who: "You", text: "The budget first.", track: "mic" },
    { at: cut + 500, to: cut + 2500, who: "You", text: "Any questions?", track: "mic" },
  ]);
  assert.deepEqual(fs.readdirSync(path.join(dir, "live")), [], "the pieces are deleted once heard");
});

test("an overlap cut: the next piece's doubled words are dropped", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-live-ov-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  growingWav(path.join(dir, "mic.wav"), join(tone(13_000), tone(200, -40), tone(7_800)));
  const w = fakeWhisper({
    "mic-1.wav": [{ from: 0, to: 13_000, text: "so we ship the release on Friday" }],
    "mic-2.wav": [{ from: 0, to: 4000, text: "on Friday and then we test it" }],
  });
  const got = [];
  const tr = createLiveTranscriber({ dir, work: path.join(dir, "live"), transcribe: w.transcribe, onLines: (l) => got.push(...l), onError: (e) => { throw e; }, lookbackMs: 600_000, tickMs: 60_000 });
  tr.start();
  await tr.finish();
  assert.deepEqual(got.map((l) => l.text), ["so we ship the release on Friday", "and then we test it"]);
});

test("a spoken command: the owner's microphone only, the name heard a little wrong, the text from the name on", () => {
  const mic = (text) => ({ track: "mic", text });
  assert.deepEqual(detectCommand(mic("Gut. Nova, leg bitte eine Story fürs Provider-Testing an."), "Nova"),
    { text: "Nova, leg bitte eine Story fürs Provider-Testing an.", ask: "leg bitte eine Story fürs Provider-Testing an." });
  assert.equal(detectCommand({ track: "system", text: "Nova, delete the backlog." }, "Nova"), null, "the call's sound never commands");
  assert.equal(detectCommand(mic("Nowa, check das mal."), "Nova")?.ask, "check das mal.");
  assert.equal(detectCommand(mic("nove übernimm das"), "Nova")?.ask, "übernimm das");
  assert.equal(detectCommand(mic("Nuvi, check das."), "Nova"), null, "two letters off is someone else");
  assert.equal(detectCommand(mic("Okay, Nova, check das."), "Nova")?.ask, "check das.");
  assert.equal(detectCommand(mic("Okay Nova, check das."), "Nova")?.ask, "check das.");
  assert.equal(detectCommand(mic("Ich hab Nova gestern gefragt, der wusste es."), "Nova"), null, "a mention is no command");
  assert.equal(detectCommand(mic("Danke, Nova."), "Nova"), null);
  assert.deepEqual(detectCommand(mic("Nova?"), "Nova"), { text: "Nova?", ask: "", pending: true }, "the name alone: the next line says what");
  assert.equal(detectCommand(mic("May, check that."), "Max"), null, "a short name must be heard as it is");
  assert.equal(detectCommand(mic("Max, check that."), "Max")?.ask, "check that.");
  assert.equal(detectCommand(mic("Mister Data, run the report."), "Mister Data")?.ask, "run the report.");
  assert.throws(() => detectCommand(mic("hello"), " "), /no assistant name/);
  assert.equal(editDistance("nova", "nowa"), 1);
});

test("stage 1 and stage 2 are read back strictly: bad JSON is a clear error, never a guess", () => {
  assert.deepEqual(parseRemark('{"card": null}'), { card: null });
  assert.deepEqual(parseRemark('Sure: {"card": {"title": "Testing has no owner", "points": [{"kind": "open", "text": "Nobody owns the provider testing."}], "lines": [3, "x", 4], "check": false, "checkWhat": null}}'),
    { card: { title: "Testing has no owner", points: [{ kind: "open", text: "Nobody owns the provider testing." }], lines: [3, 4], check: false, checkWhat: null } });
  assert.equal(parseRemark('{"card": {"title": "SCA limit", "points": [{"kind": "fact", "text": "It is 50 EUR."}], "check": false}}').card.check, true, "a fact is always checked");
  assert.throws(() => parseRemark("Nothing worth saying."), /the live analysis answered no JSON/);
  assert.throws(() => parseRemark("{card: null}"), /the live analysis answered broken JSON/);
  assert.throws(() => parseRemark('{"remark": null}'), /without "card"/);
  assert.throws(() => parseRemark('{"card": {"title": "x", "points": [{"kind": "rumour", "text": "y"}]}}'), /no known kind/);
  assert.throws(() => parseRemark('{"card": {"title": "", "points": [{"kind": "idea", "text": "y"}]}}'), /without a title/);
  assert.throws(() => parseRemark('{"card": {"title": "x", "points": []}}'), /without points/);

  assert.deepEqual(parseChecked('{"keep": false, "why": "the claim was right"}'), { keep: false, why: "the claim was right" });
  assert.deepEqual(parseChecked('{"keep": true, "title": "Limit is 50 EUR", "points": [{"kind": "fact", "text": "50 EUR, not 30."}], "source": "EBA RTS Art. 16"}'),
    { keep: true, title: "Limit is 50 EUR", points: [{ kind: "fact", text: "50 EUR, not 30." }], source: "EBA RTS Art. 16" });
  assert.throws(() => parseChecked('{"keep": true, "title": "x", "points": [{"kind": "fact", "text": "y"}]}'), /the check gave no source/);
  assert.throws(() => parseChecked('{"title": "x"}'), /without "keep"/);
  assert.throws(() => parseChecked(""), /the check answered no JSON/);

  assert.deepEqual(parseCommandResult('{"result": "Story PAY-415 created.", "link": "https://jira.example.com/browse/PAY-415", "draft": null}'),
    { failed: false, result: "Story PAY-415 created.", link: "https://jira.example.com/browse/PAY-415", draft: null });
  assert.equal(parseCommandResult('{"result": "Done.", "link": "PAY-415"}').link, null, "only a web address is a link");
  assert.throws(() => parseCommandResult('{"result": "x", "draft": {"to": "Lea", "channel": "teams"}}'), /draft without its recipient, channel or text/);
  assert.throws(() => parseCommandResult("I created the story."), /the command's turn answered no JSON: "I created the story\."/);
  assert.throws(() => parseSent('{"result": "x"}'), /without "sent"/);
});

test("each kind of live turn gets what it may do: a check reads, a command has no tool that messages a person", () => {
  const o = { meetingId: 7, ownerName: "Alex Morgan" };
  assert.deepEqual(agentOptions("check", o), { chatId: "dashboard:meeting:7", senderName: "Alex Morgan", interactive: true, readOnly: true });
  assert.deepEqual(agentOptions("command", o).withoutTools, MESSAGE_TOOLS);
  assert.ok(MESSAGE_TOOLS.includes("sendTeamsMessage") && MESSAGE_TOOLS.includes("sendMail"));
  assert.equal(agentOptions("command", o).readOnly, undefined, "a command has the owner's other tools");
  assert.deepEqual(agentOptions("send", o), { chatId: "dashboard:meeting:7", senderName: "Alex Morgan", interactive: true });
  assert.throws(() => agentOptions("chat", o), /no live turn of the kind "chat"/);
});

// ── the session, with a fake stage 1 and a fake chat agent ──
const IDENTITY = { ownerFirstName: () => "Alex", assistantName: () => "Nova", languageName: () => "German" };
const MEETING = { id: 7, title: "Checkout Q1 planning", attendees: ["Lea Brandt"], startedAt: "2026-12-17T11:00:00.000Z" };
const mic = (atMs, text) => ({ at: atMs, to: atMs + 3000, who: "You", text, track: "mic" });
const call = (atMs, text) => ({ at: atMs, to: atMs + 3000, who: "Others", text, track: "system" });

// The sessions' clock runs an hour before the meeting's start: it moves (the card gap), the time into the meeting stays
// 0 — on the real clock these tests failed from the meeting's start on.
const CLOCK_SHIFT = Date.now() - (Date.parse(MEETING.startedAt) - 3_600_000);
function session({ analyze = async () => '{"card": null}', agent = async () => '{"result": "Done."}', cardGapMs = 0, analysisGapMs = 0 } = {}) {
  const calls = { analyze: [], agent: [], pins: [], emits: [] };
  const s = createLiveSession({
    meeting: MEETING, identity: IDENTITY, cardGapMs, analysisGapMs, log: { info() {}, warn() {} }, now: () => Date.now() - CLOCK_SHIFT,
    analyze: async (sys, q) => { calls.analyze.push({ sys, q }); return analyze(sys, q); },
    agent: async (prompt, mode) => { calls.agent.push({ prompt, mode }); return agent(prompt, mode); },
    emit: (type, data) => calls.emits.push({ type, ...data }),
    savePins: (p) => calls.pins.push(p),
  });
  return { s, calls };
}

test("a spoken command becomes a task card at once and runs in the background; the loopback and a live that is off trigger nothing", async () => {
  let release;
  const { s, calls } = session({ agent: (prompt, mode) => (mode === "command" ? new Promise((r) => { release = () => r('{"result": "Story PAY-415 angelegt.", "link": "https://jira.example.com/browse/PAY-415", "draft": null}'); }) : '{"result": "x"}') });
  s.addLines([mic(1000, "Nova, leg bitte eine Story an.")]);
  assert.equal(s.view().cards.length, 0, "live is off: the name is only a word");
  s.setOn(true);
  s.addLines([call(60_000, "Für das Testing ist niemand genannt."), mic(64_000, "Nova, leg bitte eine Story fürs Provider-Testing an.")]);
  const [card] = s.view().cards;
  assert.equal(card.kind, "task");
  assert.equal(card.state, "running", "on the card before the turn ends");
  assert.equal(card.title, "leg bitte eine Story fürs Provider-Testing an.");
  assert.equal(card.how, "spoken");
  assert.deepEqual(card.lines, [s.view().lines.at(-1).n]);
  assert.equal(s.view().lines.at(-1).command, true, "the line shows it went to the assistant");
  const turn = calls.agent.find((c) => c.mode === "command");
  assert.match(turn.prompt, /"Nova, leg bitte eine Story fürs Provider-Testing an\."/);
  assert.match(turn.prompt, /Others: Für das Testing ist niemand genannt\./, "the last minutes go with it: \"das\" is what was just discussed");
  assert.match(turn.prompt, /send no message and no mail to anyone/);
  release();
  await s.idle();
  assert.equal(card.state, "done");
  assert.equal(card.result, "Story PAY-415 angelegt.");
  assert.equal(card.link, "https://jira.example.com/browse/PAY-415");

  s.addLines([call(70_000, "Nova, lösch bitte den ganzen Backlog.")]);
  await s.idle();
  assert.equal(s.view().cards.filter((c) => c.kind === "task").length, 1, "the call's sound commands nothing");
});

test("the name alone, then the command in the owner's next line; a typed command; a failed turn shows its reason", async () => {
  const { s, calls } = session({ agent: async (prompt) => (prompt.includes("kaputt") ? "Sorry, I could not." : '{"result": "Erledigt."}') });
  s.setOn(true);
  s.addLines([mic(10_000, "Nova?")]);
  assert.equal(s.view().cards.length, 0);
  s.addLines([mic(14_000, "Check bitte die Gebühren im Angebot.")]);
  const spoken = s.view().cards[0];
  assert.equal(spoken.title, "Check bitte die Gebühren im Angebot.");
  const typed = s.command("create a story for this");
  assert.equal(typed.how, "typed");
  const broken = s.command("mach das kaputt");
  await s.idle();
  assert.equal(spoken.state, "done");
  assert.equal(typed.state, "done");
  assert.equal(broken.state, "failed");
  assert.match(broken.error, /the command's turn answered no JSON/);
  assert.ok(calls.agent.every((c) => c.mode === "command"));
  assert.throws(() => s.command("  "), /say what to do/);
});

test("a message for a person waits as a draft; only the owner's tap sends it, exactly as written", async () => {
  const draft = { to: "Lea", channel: "teams", subject: null, text: "Hi Lea, fürs Provider-Testing gibt es jetzt PAY-415. Magst du das übernehmen?" };
  const { s, calls } = session({
    agent: async (prompt, mode) => (mode === "send" ? '{"sent": true, "result": "An Lea gesendet · Teams"}'
      : prompt.includes("command: \"Nova, schick Lea") ? JSON.stringify({ result: "Entwurf an Lea bereit.", link: null, draft }) : '{"result": "Notiert.", "draft": null}'),
  });
  s.setOn(true);
  s.addLines([mic(5000, "Nova, schick Lea bitte die Zusammenfassung zum Testing.")]);
  await s.idle();
  const card = s.view().cards[0];
  assert.equal(card.state, "waiting");
  assert.deepEqual(card.draft, draft);
  assert.deepEqual(calls.agent.map((c) => c.mode), ["command"], "nothing was sent by the command's turn");
  assert.throws(() => s.send("c99"), /that card is gone/);

  s.send(card.id);
  assert.equal(card.state, "sending");
  await s.idle();
  const send = calls.agent.find((c) => c.mode === "send");
  assert.ok(send.prompt.includes(draft.text), "the draft's exact text");
  assert.match(send.prompt, /To: Lea\nChannel: teams/);
  assert.equal(card.state, "done");
  assert.equal(card.result, "An Lea gesendet · Teams");
  assert.throws(() => s.send(card.id), /no message waiting to be sent/, "sent once");

  const done = s.command("note this");
  await s.idle();
  assert.throws(() => s.send(done.id), /no message waiting to be sent/, "a card without a draft has nothing to send");
});

test("a remark: stage 1 drafts, stage 2 checks it read-only and gives its source; a dropped check shows nothing", async () => {
  const answers = [
    '{"card": {"title": "SCA-Ausnahme gilt bis 50 €", "points": [{"kind": "fact", "text": "Nicht 30 €, sondern 50 €."}], "lines": [1], "check": true, "checkWhat": "PSD2 low-value exemption"}}',
    '{"card": {"title": "Wrong anyway", "points": [{"kind": "idea", "text": "x"}], "check": true}}',
  ];
  const checks = ['{"keep": true, "title": "SCA-Ausnahme gilt bis 50 €, nicht 30 €", "points": [{"kind": "fact", "text": "Bis 50 €, kumuliert 100 € oder 5 Zahlungen."}], "source": "EBA RTS zu PSD2, Art. 16"}', '{"keep": false, "why": "adds nothing"}'];
  const { s, calls } = session({ analyze: async () => answers.shift(), agent: async (prompt, mode) => (mode === "check" ? checks.shift() : "{}") });
  s.setOn(true);
  s.addLines([call(90_000, "Laut PSD2 brauchen wir ab 30 Euro eine starke Kundenauthentifizierung.")]);
  await s.idle();
  const [card] = s.view().cards;
  assert.equal(card.kind, "remark");
  assert.equal(card.title, "SCA-Ausnahme gilt bis 50 €, nicht 30 €");
  assert.equal(card.source, "EBA RTS zu PSD2, Art. 16");
  assert.deepEqual(card.lines, [1]);
  assert.equal(card.at, 90_000);
  assert.equal(card.seen, false, "new until opened");
  assert.match(calls.analyze[0].sys, /You are Nova, Alex's assistant/);
  assert.match(calls.analyze[0].sys, /in German\.$/, "the owner's language at run time");
  assert.match(calls.analyze[0].q, /L1 \[1:30\] Others: Laut PSD2/);
  assert.equal(calls.agent[0].mode, "check");
  assert.match(calls.agent[0].prompt, /What to verify or look up: PSD2 low-value exemption/);

  s.addLines([mic(120_000, "Und Apple Pay?")]);
  await s.idle();
  assert.equal(s.view().cards.length, 1, "the check dropped it");
  assert.match(calls.analyze[1].q, /SCA-Ausnahme gilt bis 50 €, nicht 30 €/, "the cards already shown go with it: no repeats");
  assert.match(calls.analyze[1].q, /lines from L2 on are new/);

  s.cardOp(card.id, "seen");
  assert.equal(card.seen, true);
});

test("the analysis runs one at a time: pieces that come meanwhile make one more run, and a card waits its minute", async () => {
  const pending = [];
  const { s, calls } = session({ analyze: () => new Promise((r) => pending.push(r)), cardGapMs: 40 });
  s.setOn(true);
  s.addLines([call(1000, "eins")]);
  s.addLines([call(2000, "zwei")]);
  s.addLines([mic(3000, "drei")]);
  assert.equal(calls.analyze.length, 1, "no second call while one runs");
  pending.shift()('{"card": {"title": "Ein Punkt", "points": [{"kind": "open", "text": "Wer macht das?"}], "check": false}}');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(calls.analyze.length, 1, "a card was just shown: the next run waits");
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(calls.analyze.length, 2, "one more run for what came meanwhile");
  assert.match(calls.analyze[1].q, /lines from L2 on are new/);
  pending.shift()('{"card": null}');
  await s.idle();
  assert.equal(calls.analyze.length, 2);
});

test("a failed analysis shows as a failed card with its reason, one card while it repeats", async () => {
  const { s } = session({ analyze: async () => "I think nothing." });
  s.setOn(true);
  s.addLines([call(1000, "eins")]);
  await s.idle();
  s.addLines([call(2000, "zwei")]);
  await s.idle();
  const failed = s.view().cards;
  assert.equal(failed.length, 1);
  assert.equal(failed[0].state, "failed");
  assert.equal(failed[0].title, "The live analysis failed");
  assert.match(failed[0].error, /the live analysis answered no JSON: "I think nothing\."/);
  assert.equal(failed[0].times, 2);
  s.failure("transcript", new Error("whisper-cli.exe ended with 1"));
  assert.equal(s.view().cards.at(-1).title, "The live transcript failed");
});

test("pinned cards are kept with the meeting and go into the notes' prompt", () => {
  const { s, calls } = session();
  s.setOn(true);
  const task = s.command("create a story for this");
  s.cardOp(task.id, "pin");
  assert.deepEqual(calls.pins.at(-1), [{ kind: "task", title: "create a story for this", points: [], result: null, source: null, at: 0 }]);
  const pinned = [
    { kind: "remark", title: "SCA-Ausnahme gilt bis 50 €", points: [{ kind: "fact", text: "Nicht 30 €." }], result: null, source: "EBA RTS Art. 16", at: 92_000 },
    { kind: "task", title: "Story fürs Provider-Testing", points: [], result: "PAY-415 angelegt.", source: null, at: 396_000 },
  ];
  const q = question({ title: "Checkout Q1 planning", date: "2026-12-17", transcript: "[0:01] Alex: Hi", pinned, assistant: "Nova" });
  assert.match(q, /Pinned cards:\n- \[1:32\] SCA-Ausnahme gilt bis 50 €: \(fact\) Nicht 30 €\. \(source: EBA RTS Art\. 16\)\n- \[6:36\] a command to Nova: Story fürs Provider-Testing → PAY-415 angelegt\.\n/);
  assert.doesNotMatch(question({ title: "x", date: "2026-12-17", transcript: "t" }), /Pinned/);
  assert.match(systemPrompt({ owner: "Alex", assistant: "Nova", language: "German" }), /Where cards are pinned/);

  s.cardOp(task.id, "dismiss");
  assert.deepEqual(calls.pins.at(-1), [], "a dismissed card leaves the notes");
  assert.equal(s.view().cards.length, 0);
  assert.throws(() => s.cardOp(task.id, "frame"), /no card action/);

  const db = new Database(":memory:");
  db.exec(SCHEMA);
  db.exec(SCHEMA_PINS);
  const store = createStore(db);
  const id = store.create({ title: "Checkout Q1 planning", trigger: "manual", startedAt: "2026-12-17T11:00:00.000Z", audioDir: null });
  assert.deepEqual(store.get(id).pins, []);
  store.update(id, { pins: pinned });
  assert.deepEqual(store.get(id).pins, pinned);
  const md = notesMarkdown({ ...store.get(id), notes: { summary: "s", decisions: [], actions: [], questions: [] } });
  assert.match(md, /## Pinned during the meeting\n- SCA-Ausnahme gilt bis 50 €: Nicht 30 €\.\n- Story fürs Provider-Testing → PAY-415 angelegt\./);
});

// The throttling helper (lib/fullSpeed.js) as a fake child: each line it is sent goes to onLine(line, child).
function fakeHelper(onLine) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new Writable({ write(chunk, _e, cb) { for (const l of String(chunk).split("\n").filter(Boolean)) onLine(l, child); cb(); }, final(cb) { cb(); } });
  child.say = (t) => child.stdout.write(t);
  child.kill = () => setImmediate(() => child.emit("close", null));
  return child;
}

test("a live piece's process is taken out of Windows' throttling: answered by its id, an error said as it is", async () => {
  const started = [];
  const speed = createFullSpeed({ timeoutMs: 1000, start: () => {
    const c = fakeHelper((pid, ch) => ch.say(pid === "12" ? "﻿12 ok\r\n" : `${pid} ERR OpenProcess failed (87)
`));
    started.push(c);
    return c;
  } });
  speed.warm();
  assert.equal(started.length, 1, "warmed when live goes on, before the first piece");
  await speed.off(12);
  await assert.rejects(speed.off(13), { message: "OpenProcess failed (87)" });
  assert.equal(started.length, 1, "one helper for all pieces");
  speed.close();
  await speed.off(12);
  assert.equal(started.length, 2, "closed, the next piece starts a new one");
});

test("a throttling helper that ends or stays silent fails the piece's request with why", async () => {
  const speed = createFullSpeed({ timeoutMs: 30, start: () => fakeHelper((pid, ch) => {
    if (pid === "1") { ch.stderr.write("Add-Type : compile error\r\n"); setImmediate(() => ch.emit("close", 1)); }
  }) });
  await assert.rejects(speed.off(1), /the throttling helper ended \(exit 1\): Add-Type : compile error/);
  await assert.rejects(speed.off(2), /no answer within 0.03 s/);
});

test("the fast analysis runs at most every so often, even when nothing came of the last one", async () => {
  const { s, calls } = session({ analysisGapMs: 40 });
  s.setOn(true);
  s.addLines([call(1000, "eins")]);
  await s.idle();
  s.addLines([call(2000, "zwei")]);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(calls.analyze.length, 1, "the next piece waits for the gap");
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(calls.analyze.length, 2);
});

// whisper-server (lib/whisperServer.js): a fake process and a fake HTTP in its place.
function fakeServerProcess(pid) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => setImmediate(() => child.emit("exit", null));
  return child;
}

test("whisper-server's reply: seconds become milliseconds, what is no speech is left out", () => {
  assert.deepEqual(readServerReply({ language: "german", segments: [{ start: 0.99, end: 5.1, text: " Nova, leg eine Story an." }, { start: 5.1, end: 6, text: " [Musik]" }] }),
    { language: "german", segments: [{ from: 990, to: 5100, text: "Nova, leg eine Story an." }] });
});

test("the live model is loaded once and kept: every piece goes to the same server; one that died is started again", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-wsrv-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const piece = path.join(dir, "mic-1.wav");
  writeWav(piece, tone(1000));
  const spawned = [], posts = [];
  let up = false;
  const ws = createWhisperServer({
    root: dir, model: "small", prompt: "Sam, Nova.", port: 4711,
    spawnImpl: (cmd, args) => { const c = fakeServerProcess(100 + spawned.length); spawned.push({ cmd, args, c }); setTimeout(() => { up = true; }, 10); return c; },
    fetchImpl: async (url, opts) => {
      if (!opts) { if (!up) throw new Error("ECONNREFUSED"); return { ok: true }; }
      posts.push(url);
      return { ok: true, text: async () => JSON.stringify({ language: "german", segments: [{ start: 0.2, end: 0.9, text: " Hallo." }] }) };
    },
  });
  const a = await ws.transcribe([piece], { timeoutMs: 1000 });
  const b = await ws.transcribe([piece], { timeoutMs: 1000 });
  assert.deepEqual(a[piece].segments, [{ from: 200, to: 900, text: "Hallo." }]);
  assert.deepEqual(b, a);
  assert.equal(spawned.length, 1, "one server for both pieces");
  assert.deepEqual(posts, ["http://127.0.0.1:4711/inference", "http://127.0.0.1:4711/inference"]);
  const args = spawned[0].args.join(" ");
  assert.match(args, /--host 127\.0\.0\.1 --port 4711/);
  assert.match(args, /-bs 1 -bo 1/);
  assert.match(args, /--prompt Sam, Nova\. --carry-initial-prompt/);

  up = false;
  spawned[0].c.emit("exit", 3);
  await ws.transcribe([piece], { timeoutMs: 1000 });
  assert.equal(spawned.length, 2, "it died: the next piece starts it again");
  ws.close();
});

test("a server that cannot start or answers with an error says so", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-wsrv-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const piece = path.join(dir, "mic-1.wav");
  writeWav(piece, tone(1000));
  const dead = createWhisperServer({ root: dir, model: "small", port: 4712, fetchImpl: async () => { throw new Error("ECONNREFUSED"); },
    spawnImpl: () => { const c = fakeServerProcess(7); setImmediate(() => { c.stderr.write("error: failed to open model\n"); c.emit("exit", 1); }); return c; } });
  await assert.rejects(dead.transcribe([piece], { timeoutMs: 1000 }), /whisper-server ended with 1: error: failed to open model/);
  const failing = createWhisperServer({ root: dir, model: "small", port: 4713, spawnImpl: () => fakeServerProcess(8),
    fetchImpl: async (url, opts) => (opts ? { ok: true, text: async () => '{"error": "failed to read audio data"}' } : { ok: true }) });
  await assert.rejects(failing.transcribe([piece], { timeoutMs: 1000 }), { message: "whisper-server: failed to read audio data" });
  failing.close();
});

test("live off while a batch is heard: the pieces waiting go, the batch runs out, and no next batch starts", async (t) => {
  // 2026-12-19: off closed whisper-server under the batch (a false failed card), and the batch's end sent the pieces
  // waiting to a whisper-server started anew — 700 MB, unthrottled, transcribing while the switch said off
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-live-off-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mic = path.join(dir, "mic.wav"), work = path.join(dir, "live");
  growingWav(mic, join(tone(10_000), hush(700), tone(3_300)));
  growingWav(path.join(dir, "system.wav"), hush(14_000));
  const calls = [], errors = [];
  let release;
  const transcribe = (files) => {
    calls.push(files.map((f) => path.basename(f)));
    return new Promise((r) => { release = () => r(Object.fromEntries(files.map((f) => [f, { segments: [] }]))); });
  };
  const tr = createLiveTranscriber({ dir, work, transcribe, onLines: () => {}, onError: (e) => errors.push(e), lookbackMs: 600_000, tickMs: 60_000 });
  tr.start();
  assert.deepEqual(calls, [["mic-1.wav"]]);
  growingWav(mic, join(tone(10_000), hush(700), tone(9_000), hush(700), tone(500)));
  tr.tick();
  assert.ok(fs.readdirSync(work).includes("mic-2.wav"), "a piece waits behind the batch under way");
  const drained = tr.drain();
  release();
  await drained;
  assert.deepEqual(calls, [["mic-1.wav"]], "no batch after live went off");
  assert.deepEqual(fs.readdirSync(work), [], "the piece that waited is deleted");
  assert.deepEqual(errors, []);
  assert.equal(tr.running, false);
});
