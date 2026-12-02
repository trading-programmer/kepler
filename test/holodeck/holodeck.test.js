// The Holodeck (assistant/holodeck/): the stream's checker, a build from its first line to its end, what is kept and
// what the designer is asked. core/db.js is in memory under node --test; the designer and the lookup are the tests' own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLineParser, standingLines } from "../../assistant/holodeck/schema.js";
import { startHologram, getHologram, recentHolograms, onHologramStarted, holodeckSettings, saveHolodeckSettings, removeHologram, changeHologram, markShown, shownHologramId, removeFromHologram } from "../../assistant/holodeck/index.js";
import { questionFor, holodeckPrompt } from "../../assistant/holodeck/prompt.js";
import { MODELS, THINKING, designContext, settingsError, copilotModels } from "../../assistant/holodeck/models.js";
import { getConfig } from "../../core/config.js";

const HEADER = '{"t":"obj","lens":"system","title":"Redis","size":[11,4.4,3.6]}';
const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const knowsNothing = async () => ({ text: null, units: 0, facts: 0, note: null });

test("the checker takes the header first, a group before what sits in it, links and infos between ids it knows", () => {
  const parse = createLineParser();
  assert.equal(parse('{"t":"part","id":"a","name":"A","shape":"sphere","r":1}').error, "the header line has not come yet");
  assert.ok(parse(HEADER).line);
  assert.ok(parse("").skip);
  assert.ok(parse("```json").skip);
  assert.equal(parse("Here is your hologram:").error, "not JSON");
  assert.equal(parse('{"t":"scene"}').error, 'unknown line type "scene"');
  assert.equal(parse('{"t":"part","id":"k","name":"Key","in":"keys","shape":"box","size":[1,1,1]}').error, '"in": no group "keys" yet');
  assert.ok(parse('{"t":"grp","id":"keys","name":"Keys","repeat":{"n":4,"step":[0,0,1]}}').line);
  const part = parse('{"t":"part","id":"k","name":"Key","in":"keys","shape":"box","size":[1,1,1],"bogus":1}');
  assert.ok(part.line);
  assert.equal(part.line.bogus, undefined, "what the schema does not know is dropped");
  assert.equal(parse('{"t":"part","id":"k","name":"Again","shape":"sphere","r":1}').error, 'id "k" is taken');
  assert.match(parse('{"t":"part","id":"c","name":"Cyl","shape":"cylinder","r":1}').error, /cylinder needs "h"/);
  assert.ok(parse('{"t":"part","id":"g","name":"ServiceBus topics","shape":"glyph","text":"since 2026-10-01: throws if missing"}').line, "a long card still draws");
  assert.equal(parse('{"t":"part","id":"g2","name":"Card","shape":"glyph","text":"a card that says far more than any card on a hologram should"}').line.text,
    "a card that says far more than any card on a…", "a long card is cut on a whole word");
  assert.equal(parse('{"t":"link","from":"k","to":"nope"}').error, 'link to unknown id "nope"');
  assert.equal(parse('{"t":"link","from":"k","to":"k"}').error, "a link needs two different ends");
  assert.ok(parse('{"t":"link","from":"k","to":"keys","label":"read","each":true}').line);
  assert.equal(parse('{"t":"info","id":"ghost","text":"x"}').error, 'info for unknown id "ghost"');
  assert.ok(parse('{"t":"info","id":"keys","text":"Every key lives in RAM."}').line);
  assert.equal(parse(HEADER).error, "a second header line");
});

test("words too long are cut, not refused: a header with a long summary still opens the hologram", () => {
  const parse = createLineParser();
  const summary = "The web app starts an order session through the public API; ".repeat(6).trim();
  const head = parse(JSON.stringify({ t: "obj", lens: "system", title: "Acme Order Pipeline", summary, size: [10, 4, 4] }));
  assert.ok(head.line, head.error);
  assert.ok(head.line.summary.length <= 240 && head.line.summary.endsWith("…"), head.line.summary);
  const part = parse(JSON.stringify({ t: "part", id: "a", name: "Connection session state machine and heartbeat keeper ".repeat(2), shape: "sphere", r: 1 }));
  assert.ok(part.line, part.error);
  assert.ok(part.line.name.length <= 80 && part.line.name.endsWith("…"));
  assert.ok(parse('{"t":"part","id":"b","name":"B","shape":"sphere","r":1}').line);
  assert.ok(parse(JSON.stringify({ t: "link", from: "a", to: "b", label: "commands over Azure Service Bus to the handlers" })).line.label.length <= 40);
  assert.ok(parse(JSON.stringify({ t: "info", id: "a", text: "x ".repeat(150) })).line.text.length <= 200);
  assert.match(createLineParser()('{"t":"obj","title":"No size"}').error, /^size:/, "what a hologram cannot be drawn without is still refused");
});

test("the copies budget counts a part's copies under every copy of its group", () => {
  const parse = createLineParser();
  parse(HEADER);
  assert.ok(parse('{"t":"grp","id":"g","name":"G","repeat":{"n":72,"axis":"y"},"mirror":"x"}').line); // 144 copies
  assert.match(parse('{"t":"part","id":"p","name":"P","in":"g","shape":"box","size":[1,1,1],"repeat":{"n":30,"axis":"x"}}').error, /too many copies \(4464 > 4000\)/);
  assert.ok(parse('{"t":"part","id":"q","name":"Q","in":"g","shape":"box","size":[1,1,1],"repeat":{"n":20,"axis":"x"}}').line); // 144 + 2880
});

test("a build streams each line once it is whole, keeps what was refused, ends done, and tells who listens it began", async () => {
  const heard = [];
  const off = onHologramStarted((h) => heard.push(h));
  const loop = '{"t":"part","id":"loop","name":"Event loop","shape":"torus","r":0.5,"tube":0.05,"fx":"spin"}';
  let release;
  const gate = new Promise((r) => { release = r; });
  let asked = null;
  const write = async (question, onDelta) => {
    asked = question;
    onDelta(`${HEADER}\n${loop.slice(0, 30)}`);
    await gate;
    onDelta(`${loop.slice(30)}\n{"t":"part","id":"tip","name":"Tip","shape":"cone","r":1}\n{"t":"info","id":"loop","text":"One thread runs every command."}`);
  };
  const gather = async () => ({ text: "From the atlas (units of the owner's code):\n## Redis cache — billing-service/Cache", units: 1, facts: 0, note: null });
  const h = startHologram("Redis", { lens: "system", write, gather });
  assert.deepEqual(heard, [{ id: h.id, subject: "Redis", from: 0 }]);
  off();
  await settle();
  assert.match(asked, /^Subject: Redis\n\nLens: system\. The owner chose it/);
  assert.match(asked, /What Kepler knows:\nFrom the atlas/);
  const mid = getHologram(h.id);
  assert.equal(mid.status, "writing");
  assert.deepEqual(mid.lines.map((l) => l.t), ["obj"], "the part still being written has not come");
  release();
  await settle();
  const done = getHologram(h.id, 1);
  assert.equal(done.status, "done");
  assert.equal(done.from, 1);
  assert.equal(done.next, 3);
  assert.deepEqual(done.lines.map((l) => `${l.t}:${l.id}`), ["part:loop", "info:loop"]);
  assert.deepEqual(done.rejected.map((r) => r.error), ['h: cone needs "h"']);
  assert.equal(done.title, "Redis");
  assert.equal(done.lensUsed, "system");
  assert.equal(done.context.units, 1);
  assert.ok(done.timings.firstPart >= done.timings.firstText);
  assert.ok(recentHolograms().some((x) => x.id === h.id && x.parts === 1 && x.title === "Redis"), "kept, with its parts counted");
});

test("a build where no part comes through fails and says why", async () => {
  const h = startHologram("Nothing", { write: async (q, onDelta) => onDelta(`${HEADER}\n{"t":"part","id":"x","name":"X","shape":"box"}\n`), gather: knowsNothing });
  await settle();
  const r = getHologram(h.id);
  assert.equal(r.status, "failed");
  assert.match(r.error, /no part came through \(first refusal: size: box needs "size"\)/);
});

test("a subject is asked for, a lens checked, an unknown hologram is a 404", () => {
  assert.throws(() => startHologram("  "), (e) => e.status === 400 && /Say what to build/.test(e.message));
  assert.throws(() => startHologram("Redis", { lens: "dream" }), (e) => e.status === 400 && /No lens "dream"/.test(e.message));
  assert.throws(() => getHologram("nope"), (e) => e.status === 404);
});

test("model and thinking: the saved pair by default, a pair a model cannot do refused, a build's own pair kept with it", async () => {
  const cfg = getConfig();
  const before = cfg.holodeck;
  delete cfg.holodeck;
  try {
    assert.deepEqual([holodeckSettings().model, holodeckSettings().thinking, holodeckSettings().assistantName], ["claude-sonnet-5-5", "off", "Kepler"]);
    const refused = (pair, why) => assert.throws(() => saveHolodeckSettings(pair), (e) => e.status === 400 && why.test(e.message));
    refused({ model: "claude-opus-5-5", thinking: "off" }, /^Opus 5\.5 always thinks: Low at the least\.$/);
    refused({ model: "claude-haiku-4-5-20251001", thinking: "low" }, /^Haiku 4\.5 does not think: Off only\.$/);
    refused({ model: "gpt-5", thinking: "off" }, /^No model "gpt-5"/);
    refused({ model: "claude-sonnet-5", thinking: "max" }, /^Thinking is one of off, low, medium, high/);
    const s = saveHolodeckSettings({ model: "claude-opus-5-5", thinking: "low" });
    assert.deepEqual([s.model, s.thinking, s.models.length], ["claude-opus-5-5", "low", MODELS.length]);

    const used = [];
    const write = async (q, onDelta, how) => { used.push(how); onDelta(`${HEADER}\n{"t":"part","id":"a","name":"A","shape":"sphere","r":1}\n`); };
    const a = startHologram("Redis", { write, gather: knowsNothing });
    const b = startHologram("Kafka", { model: "claude-sonnet-5", thinking: "medium", write, gather: knowsNothing });
    assert.throws(() => startHologram("Kafka", { model: "claude-fable-5-1", thinking: "off", write, gather: knowsNothing }), (e) => e.status === 400 && /Fable 5\.1 always thinks/.test(e.message));
    await settle();
    assert.deepEqual(used, [{ model: "claude-opus-5-5", thinking: "low" }, { model: "claude-sonnet-5", thinking: "medium" }]);
    assert.deepEqual([getHologram(a.id).model, getHologram(a.id).thinking, getHologram(b.id).thinking], ["claude-opus-5-5", "low", "medium"]);
  } finally {
    if (before === undefined) delete cfg.holodeck; else cfg.holodeck = before;
  }
});

test("off turns thinking off; a level is the effort adaptive thinking goes to; every model offers a level the list knows", () => {
  assert.deepEqual(designContext("claude-sonnet-5", "off"), { model: "claude-sonnet-5", disableThinking: true });
  assert.deepEqual(designContext("claude-opus-5-5", "low"), { model: "claude-opus-5-5", effort: "low" });
  for (const m of MODELS) assert.ok(m.thinking.length && m.thinking.every((t) => THINKING.includes(t)), m.id);
});

test("Copilot's models in the pickers: every thinking level (Copilot takes the effort its model has), saved as copilot:<id>", () => {
  assert.deepEqual(copilotModels([{ id: "gpt-5.2", label: "GPT-5.2 (1x)", usage: "1x" }]), [{ id: "copilot:gpt-5.2", label: "Copilot · GPT-5.2 (1x)", thinking: THINKING }]);
  for (const t of THINKING) assert.equal(settingsError("copilot:gpt-5.2", t), null);
  assert.match(settingsError("copilot:gpt-5.2", "max"), /thinking is one of/);
  assert.match(settingsError("copilot:", "off"), /no model/);
  assert.equal(holodeckSettings().models.length, MODELS.length); // Copilot's list not read here
  // A saved Copilot model stays offered while the list is not read: the picker shows it, not a blank.
  const cfg = getConfig(), before = cfg.holodeck;
  cfg.holodeck = { model: "copilot:gpt-5.2", thinking: "low" };
  try { assert.deepEqual(holodeckSettings().models.at(-1), { id: "copilot:gpt-5.2", label: "Copilot · gpt-5.2", thinking: THINKING }); }
  finally { cfg.holodeck = before; }
  assert.deepEqual(designContext("copilot:gpt-5.2", "off"), { model: "copilot:gpt-5.2", disableThinking: true });
});

test("a hologram is deleted, not while it is being built; an unknown one is a 404", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const h = startHologram("Gate", {
    write: async (q, onDelta) => { onDelta(`${HEADER}\n`); await gate; onDelta('{"t":"part","id":"a","name":"A","shape":"sphere","r":1}\n'); },
    gather: knowsNothing,
  });
  await settle();
  assert.throws(() => removeHologram(h.id), (e) => e.status === 409);
  release();
  await settle();
  assert.equal(getHologram(h.id).status, "done");
  removeHologram(h.id);
  assert.throws(() => getHologram(h.id), (e) => e.status === 404);
  assert.ok(!recentHolograms().some((x) => x.id === h.id), "gone from the list");
  assert.throws(() => removeHologram(h.id), (e) => e.status === 404);
});

const PART = (id, name) => `{"t":"part","id":"${id}","name":"${name}","shape":"sphere","r":0.3}`;
const writes = (text) => async (q, onDelta) => onDelta(text);

test("a change streams into the hologram: only new lines, checked as if they followed on, a link to what is there", async () => {
  const build = startHologram("Water", { write: writes(`${HEADER}\n${PART("h", "Hydrogen atom")}\n`), gather: knowsNothing });
  await settle();
  const asked = [], gathered = [];
  const gather = async (text, opts) => { gathered.push([text, opts?.semantic]); return { text: null, units: 0, facts: 0, note: null }; };
  const told = [];
  const off = onHologramStarted((e) => told.push(e));
  const first = changeHologram(build.id, "add an oxygen atom", {
    gather, write: async (q, onDelta) => { asked.push(q); onDelta('{"t":"part","id":"o","name":"Oxygen atom","shape":"sphere","r":0.4,"pos":[1,0,0]}\n'); },
  });
  off();
  assert.deepEqual(first, { id: build.id, title: "Redis", from: 2 });
  assert.deepEqual(told, [{ id: build.id, subject: "Water", from: 2 }], "the stations hear of it and follow from line 2");
  assert.equal(getHologram(build.id).status, "writing");
  await settle();
  const second = changeHologram(null, "connect the two", {
    gather, write: async (q, onDelta) => { asked.push(q); onDelta(`${HEADER}\n{"t":"link","from":"h","to":"o","style":"solid"}\n{"t":"link","from":"h","to":"ghost"}\n`); },
  });
  assert.equal(second.id, build.id, "no id named: the one built or changed last");
  await settle();
  const h = getHologram(build.id);
  assert.equal(h.status, "done");
  assert.deepEqual(h.lines.map((l) => l.id ?? (l.from ? `${l.from}-${l.to}` : l.t)), ["obj", "h", "o", "h-o"]);
  assert.equal(h.lines.at(-1).style, "solid");
  assert.deepEqual(h.changes.map((c) => [c.text, c.status, c.added.map((a) => a.id ?? a.t), c.refused.map((r) => r.error)]), [
    ["add an oxygen atom", "done", ["o"], []],
    ["connect the two", "done", ["link"], ["a second header line", 'link to unknown id "ghost"']],
  ]);
  assert.match(asked[0], /The hologram as it stands, its lines in order:\n\{"t":"obj"/);
  assert.match(asked[0], /The owner's change: add an oxygen atom/);
  assert.match(asked[1], /Changes before this one, the newest last:\n- "add an oxygen atom": added o "Oxygen atom"/);
  assert.deepEqual(gathered, [["add an oxygen atom", false], ["connect the two", false]], "a change's words skip the semantic search");
  assert.ok(createLineParser()(HEADER).line && !createLineParser()('{"t":"link","from":"a","to":"b","style":"dotted"}').line);
});

test("a change wants words and a hologram that came through: one being built or failed is a 409, an unknown one a 404", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const h = startHologram("Gate two", { write: async (q, onDelta) => { onDelta(`${HEADER}\n`); await gate; onDelta(`${PART("a", "A")}\n`); }, gather: knowsNothing });
  await settle();
  assert.throws(() => changeHologram(h.id, "add B"), (e) => e.status === 409 && /still being built/.test(e.message));
  release();
  await settle();
  assert.throws(() => changeHologram(h.id, "  "), (e) => e.status === 400);
  assert.throws(() => changeHologram("nope", "add B"), (e) => e.status === 404);
  const failed = startHologram("Nothing two", { write: writes(`${HEADER}\n`), gather: knowsNothing });
  await settle();
  assert.throws(() => changeHologram(failed.id, "add B"), (e) => e.status === 409 && /came through/.test(e.message));
});

test("a change without a hologram named goes to the one a station shows; deleted, to the newest", async () => {
  const one = startHologram("One", { write: writes(`${HEADER}\n${PART("a", "A")}\n`), gather: knowsNothing });
  await settle(5);
  const two = startHologram("Two", { write: writes(`${HEADER}\n${PART("a", "A")}\n`), gather: knowsNothing });
  await settle();
  markShown(one.id);
  assert.equal(changeHologram(null, "add B", { write: async () => {}, gather: knowsNothing }).id, one.id);
  await settle();
  assert.throws(() => markShown("nope"), (e) => e.status === 404);
  removeHologram(one.id);
  assert.equal(changeHologram(null, "add C", { write: async () => {}, gather: knowsNothing }).id, two.id);
  await settle();
});

test("a session's brief rides with a build and its changes; one too long is refused", async () => {
  const asked = [];
  const write = async (q, onDelta) => { asked.push(q); onDelta(`${HEADER}\n${PART("j", "Kepler")}\n`); };
  const h = startHologram("Kepler as a figure", { brief: "Voice: F8 to /api/voice/ask-stream", write, gather: knowsNothing });
  await settle();
  assert.match(asked[0], /What the owner's session knows \(it works in the code; take it as given\):\nVoice: F8/);
  assert.doesNotMatch(asked[0], /no stored knowledge/, "a brief is knowledge");
  changeHologram(h.id, "draw the Holodeck in as a closed system", { brief: "api/holodeck.js: POST /api/holodeck", write: async (q) => { asked.push(q); }, gather: knowsNothing });
  await settle();
  assert.match(asked[1], /What the owner's session knew when it was drawn:\nVoice: F8/);
  assert.match(asked[1], /What the owner's session knows for this change \(it works in the code; take it as given\):\napi\/holodeck\.js/);
  assert.equal(shownHologramId(), h.id, "the one changed last is the one a change without an id goes to");
  assert.throws(() => startHologram("X", { brief: "x".repeat(8001), write, gather: knowsNothing }), (e) => e.status === 400 && /brief of at most 8000/.test(e.message));
});

test("the designer is told to draw the owner's systems from what the assistant knows, in the owner's language; the question says when there is nothing", () => {
  const prompt = holodeckPrompt();
  assert.match(prompt, /Never invent internals it does not give/);
  assert.match(prompt, /What Kepler knows/);
  assert.match(prompt, /Names and texts in English/);
  assert.match(questionFor("V8 engine", "auto", null), /Kepler has no stored knowledge about it/);
  assert.doesNotMatch(questionFor("V8 engine", "auto", null), /Lens:/);
});

test("a del takes a group away with all in it and the links to it; its ids are free again", () => {
  const parse = createLineParser();
  parse(HEADER);
  parse('{"t":"grp","id":"hd","name":"Holodeck"}');
  parse('{"t":"grp","id":"api","name":"API","in":"hd"}');
  parse(`${PART("route", "Route").slice(0, -1)},"in":"api"}`);
  parse(PART("core", "Core"));
  assert.ok(parse('{"t":"link","from":"core","to":"route"}').line);
  assert.equal(parse('{"t":"del","id":"ghost"}').error, 'del of unknown id "ghost"');
  assert.deepEqual(parse('{"t":"del","id":"hd"}').removed.sort(), ["api", "hd", "route"]);
  assert.equal(parse('{"t":"link","from":"core","to":"route"}').error, 'link to unknown id "route"');
  assert.equal(parse('{"t":"info","id":"api","text":"x"}').error, 'info for unknown id "api"');
  assert.ok(parse(PART("route", "Route again")).line, "an id taken away is free again");
});

test("a hologram as it stands: what a del took away is gone, with what sat in it and the links and infos to it", () => {
  const lines = [
    { t: "obj", title: "T", size: [1, 1, 1] },
    { t: "grp", id: "g", name: "G" },
    { t: "part", id: "a", name: "A", in: "g", shape: "sphere", r: 1 },
    { t: "part", id: "b", name: "B", shape: "sphere", r: 1 },
    { t: "link", from: "a", to: "b" },
    { t: "info", id: "a", text: "x" },
    { t: "del", id: "g" },
    { t: "part", id: "a", name: "A again", shape: "sphere", r: 1 },
    { t: "link", from: "a", to: "b", style: "solid" },
  ];
  assert.deepEqual(standingLines(lines).map((l) => l.id ?? (l.from ? `${l.from}-${l.to}${l.style ? " solid" : ""}` : l.t)), ["obj", "b", "a", "a-b solid"]);
});

test("Remove on a card puts a del on the hologram at once; a change's designer can take parts away too", async () => {
  const h = startHologram("Water three", {
    write: writes(`${HEADER}\n{"t":"grp","id":"mol","name":"Molecule"}\n${PART("h", "Hydrogen").slice(0, -1)},"in":"mol"}\n${PART("o", "Oxygen")}\n{"t":"link","from":"h","to":"o","style":"solid"}\n`),
    gather: knowsNothing,
  });
  await settle();
  const told = [];
  const off = onHologramStarted((e) => told.push(e));
  const r = removeFromHologram(h.id, "mol");
  off();
  assert.deepEqual([r.from, r.removed.sort()], [5, ["h", "mol"]]);
  assert.deepEqual(told, [{ id: h.id, subject: "Water three", from: 5 }]);
  const after = getHologram(h.id, 5);
  assert.deepEqual(after.lines, [{ t: "del", id: "mol" }]);
  assert.deepEqual(after.changes.at(-1).text, "remove Molecule");
  assert.ok(recentHolograms().some((x) => x.id === h.id && x.parts === 1), "the list counts the parts as it stands");
  assert.throws(() => removeFromHologram(h.id, "mol"), (e) => e.status === 404 && /No part or group "mol"/.test(e.message));
  const asked = [];
  changeHologram(h.id, "remove the oxygen", { write: async (q, onDelta) => { asked.push(q); onDelta('{"t":"del","id":"o"}\n'); }, gather: knowsNothing });
  await settle();
  assert.doesNotMatch(asked[0], /"id":"mol"|"id":"h"/, "the designer sees the hologram as it stands");
  assert.match(asked[0], /- "remove Molecule": removed (mol, h|h, mol)/);
  const c = getHologram(h.id).changes.at(-1);
  assert.deepEqual([c.added, c.removed], [[], ["o"]]);
  assert.deepEqual(standingLines(getHologram(h.id).lines).map((l) => l.t), ["obj"]);
});
