// The mascot-evolution plugin: the knowledge digest, one step (digest → the model's JSON → the image model's edit →
// the eyes checked → the look, its sprite and the history kept → the owner told), the cadence, the path without an
// OpenAI key, a look whose eyes moved refused, going back to a look or the base; the core's side — the sprite endpoint
// (api/mascot.js), the sprite's making (core/mascot.js) and a proactive message's pictures.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import express from "express";
import { PNG } from "pngjs";
import db from "../../core/db.js";
import * as mascot from "../../core/mascot.js";
import createMascotRouter from "../../api/mascot.js";
import { knowledgeDigest } from "../../plugins/mascot-evolution/lib/digest.js";
import { createEvolution, PREAMBLE, EDITS_URL, IMAGE_MODEL, parseChange } from "../../plugins/mascot-evolution/lib/evolution.js";
import activate from "../../plugins/mascot-evolution/server.js";
import { dispatchProactiveDecision } from "../../assistant/proactiveDispatcher.js";
import { recentProactiveMessages } from "../../core/db.js";

const DAY = 86_400_000;
const T0 = Date.parse("2026-12-01T10:00:00Z");
const BASE = mascot.coreSource();
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "kepler-mascot-"));

// The base picture moved right by dx px: its eyes no longer where the figure draws them.
function shifted(dx) {
  const src = PNG.sync.read(BASE), out = new PNG({ width: src.width, height: src.height });
  for (let y = 0; y < src.height; y++) for (let x = 0; x < src.width; x++) {
    const i = (y * src.width + x) * 4, j = (y * src.width + Math.max(0, x - dx)) * 4;
    out.data.set(src.data.subarray(j, j + 4), i);
  }
  return PNG.sync.write(out);
}

const CHANGE = { change: "a small second moon", reason: "A second moon: a hundred facts.", imagePrompt: "Add a second small pale moon on the ring, lower left." };

// OpenAI's image endpoint as the test has it: answers with `picture`, keeps each request's form.
function openai(picture = BASE) {
  const o = { calls: [], picture };
  o.fetch = async (url, init) => {
    const form = init.body;
    o.calls.push({ url, method: init.method, auth: init.headers.Authorization, fields: Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string")),
      keys: [...form.keys()], image: Buffer.from(await form.get("image").arrayBuffer()), filename: form.get("image").name });
    return Response.json({ data: [{ b64_json: o.picture.toString("base64") }], usage: { input_tokens: 700, output_tokens: 1056 } });
  };
  return o;
}

function setup({ key = "sk-test-KEY", cadence = "weekly", picture } = {}) {
  const root = tmp(), told = [], asked = [], api = openai(picture);
  let clock = T0;
  const s = { cadence, quality: "medium", key };
  const evo = createEvolution({
    root, apiKey: () => s.key, settings: () => s, mascot, fetch: api.fetch, now: () => clock,
    identity: { assistantName: () => "Kepler", languageName: () => "English" },
    digest: async () => ({ strongest: [{ kind: "topic", name: "sailing", factCount: 40 }], lately: [], recentFacts: ["Booked a boat for May."], facts: 120, topics: 9, daysKnown: 200 }),
    ask: async (q) => { asked.push(q); return `Here: ${JSON.stringify(CHANGE)}`; },
    tell: async (entry, file) => { told.push({ entry, file }); },
  });
  return { root, evo, told, asked, api, s, at: (t) => { clock = t; } };
}

test("the digest: strongest and recent topics without people or tickets, recent facts, the net's size", () => {
  const now = Date.parse("2026-12-06T12:00:00Z"), iso = (t) => new Date(t).toISOString();
  db.exec("DELETE FROM entities; DELETE FROM memories;");
  const ent = db.prepare("INSERT INTO entities (key, kind, name, factCount, lastSeenAt) VALUES (?, ?, ?, ?, ?)");
  ent.run("topic:sailing", "topic", "sailing", 40, iso(now - 2 * DAY));
  ent.run("repo:web-app", "repo", "web-app", 25, iso(now - 90 * DAY));
  ent.run("person:Dana Lee", "person", "Dana Lee", 99, iso(now));
  ent.run("ticket:PROJ-1", "ticket", "PROJ-1", 50, iso(now));
  const mem = db.prepare("INSERT INTO memories (content, embedding, created_at, archived_at) VALUES (?, ?, ?, ?)");
  mem.run("Old fact.", Buffer.alloc(4), iso(now - 300 * DAY), null);
  mem.run("Booked a boat for May.", Buffer.alloc(4), iso(now - DAY), null);
  mem.run("A refuted fact.", Buffer.alloc(4), iso(now - DAY), iso(now));
  const d = knowledgeDigest(db, { now });
  assert.deepEqual(d.strongest.map((e) => e.name), ["sailing", "web-app"]);
  assert.deepEqual(d.lately.map((e) => e.name), ["sailing"]);
  assert.deepEqual(d.recentFacts, ["Booked a boat for May."]);
  assert.equal(d.facts, 2);
  assert.equal(d.daysKnown, 300);
});

test("a step: the model's change, the edit of the current look, the look and its sprite kept, the owner told", async () => {
  const { root, evo, told, asked, api } = setup();
  const entry = await evo.evolve();
  assert.equal(entry.n, 1);
  assert.equal(entry.from, 0);
  assert.equal(entry.reason, CHANGE.reason);
  assert.match(asked[0].question, /sailing \(topic, 40 facts\)/);
  assert.match(asked[0].question, /still the base mascot/);
  assert.match(asked[0].systemInstruction, /never change/);

  const [call] = api.calls;
  assert.equal(call.url, EDITS_URL);
  assert.equal(call.method, "POST");
  assert.equal(call.auth, "Bearer sk-test-KEY");
  assert.deepEqual({ ...call.fields, prompt: undefined }, { model: IMAGE_MODEL, quality: "medium", size: "1024x1024", output_format: "png", n: "1", prompt: undefined });
  assert.equal(call.fields.prompt, PREAMBLE + CHANGE.imagePrompt);
  assert.ok(!call.keys.includes("background"), "gpt-image-2 takes no transparent background");
  assert.ok(call.image.equals(BASE), "the first edit starts from the core mascot");

  const full = path.join(root, "looks", "1.png"), sprite = path.join(root, "looks", "1-sprite.png");
  assert.ok(fs.readFileSync(full).equals(BASE));
  assert.ok(fs.readFileSync(sprite).equals(mascot.spriteOf(BASE)), "the sprite is made as the core's is");
  assert.deepEqual(evo.look(), { id: "1", file: sprite });
  const history = JSON.parse(fs.readFileSync(path.join(root, "history.json"), "utf8"));
  assert.deepEqual(history.map((h) => [h.n, h.change, h.quality, h.usage.output_tokens]), [[1, CHANGE.change, "medium", 1056]]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "state.json"), "utf8")).current, 1);
  assert.deepEqual(told.map((t) => [t.entry.n, t.file]), [[1, full]]);

  // The next one is made on the look shown, and says so to the model.
  api.picture = BASE;
  const second = await evo.evolve();
  assert.equal(second.from, 1);
  assert.match(asked[1].question, /#1: a small second moon/);
  assert.ok(api.calls[1].image.equals(fs.readFileSync(full)));
});

test("the cadence: at most one change a week, none when only asked, a failed try waits a day", async () => {
  const { evo, api, s, at } = setup();
  assert.equal(evo.notDue(), null, "no look yet: due");
  assert.equal((await evo.tick()).n, 1);
  at(T0 + 6 * DAY);
  assert.match(evo.notDue(), /less than 7 days/);
  assert.equal(await evo.tick(), null);
  assert.equal(api.calls.length, 1);
  at(T0 + 8 * DAY);
  api.picture = shifted(40);
  await assert.rejects(evo.tick(), /not kept/);
  at(T0 + 8 * DAY + 3600_000);
  assert.match(evo.notDue(), /failed less than a day ago/);
  at(T0 + 9 * DAY + 3600_000);
  api.picture = BASE;
  assert.equal((await evo.tick()).n, 2);
  s.cadence = "manual";
  at(T0 + 90 * DAY);
  assert.match(evo.notDue(), /only when the owner asks/);
  assert.equal(await evo.tick(), null);
  assert.equal((await evo.evolve()).n, 3, "asked, it changes anyway");
});

test("without an OpenAI key nothing changes and the core mascot stays", async () => {
  const { evo, api, asked } = setup({ key: null });
  assert.match(evo.notDue(), /no OpenAI key/);
  assert.equal(await evo.tick(), null);
  await assert.rejects(evo.evolve(), /OPENAI_API_KEY/);
  assert.equal(api.calls.length + asked.length, 0);
  assert.equal(evo.look(), null);
});

test("a look whose eyes moved is refused and nothing is kept", async () => {
  const { root, evo, told } = setup({ picture: shifted(40) });
  await assert.rejects(evo.evolve(), /the new look was not kept: the left eye/);
  assert.equal(fs.existsSync(path.join(root, "looks")), false);
  assert.deepEqual(evo.history(), []);
  assert.match(evo.state().lastError, /left eye/);
  assert.equal(evo.look(), null);
  assert.equal(told.length, 0);
  assert.doesNotThrow(() => mascot.checkEyes(BASE));
  assert.throws(() => mascot.checkEyes(mascot.spriteOf(BASE)), /left eye/, "a sprite has no eyes of its own");
});

test("back to a kept look, or to the base", async () => {
  const { evo } = setup();
  await evo.evolve();
  await evo.evolve();
  assert.equal(evo.use(0), null);
  assert.equal(evo.look(), null);
  assert.equal(evo.use(1).n, 1);
  assert.equal(evo.look().id, "1");
  assert.throws(() => evo.use(7), /no look #7: the looks are #1, #2/);
  assert.throws(() => evo.use(-1), /whole number/);
});

// A synthetic render, 256 px: a navy gradient, a bright disc with a dark visor and a dark shaded underside enclosed in it,
// a thin bright ring about it framing two pockets of background, each with a soft glow.
function render() {
  const w = 256, p = new Uint8ClampedArray(w * w * 4);
  const bgAt = (y) => [5 + 5 * y / w, 15 + 25 * y / w, 40 + 50 * y / w];
  const inEllipse = (x, y, cx, cy, rx, ry) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    const bg = bgAt(y), disc = Math.hypot(x - 130, y - 130), ring = Math.abs(Math.sqrt(inEllipse(x, y, 130, 130, 120, 40)) - 1) * 40;
    let c = bg;
    const glow = Math.max(Math.max(0, 1 - (disc - 50) / 10), Math.max(0, 1 - ring / 6)) * 0.6;
    if (glow > 0) c = c.map((v, i) => v + ([110, 190, 255][i] - v) * glow);
    if (disc <= 50) c = [150, 200, 245];
    if (inEllipse(x, y, 130, 120, 32, 20) <= 1) c = [4, 20, 62];
    if (inEllipse(x, y, 130, 165, 25, 8) <= 1) c = [10, 40, 105];
    if (ring <= 1.5) c = [200, 235, 255];
    p.set([...c.map(Math.round), 255], (y * w + x) * 4);
  }
  return { w, p, bgAt, M: { size: 256, eyes: [{ x: 110, y: 120 }, { x: 150, y: 120 }], body: { x: 130, y: 130, rx: 50, ry: 50 } } };
}

test("the sprite's background is cut out: pockets in the ring go, the visor and the shade stay, the glow is partial", () => {
  const { w, p, bgAt, M } = render(), before = Uint8ClampedArray.from(p);
  mascot.cutOut(p, w, M);
  const at = (x, y) => [...p.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)];
  assert.equal(at(3, 3)[3], 0, "the corner");
  assert.equal(at(130, 230)[3], 0, "below the figure");
  assert.equal(at(45, 130)[3], 0, "the pocket between ring and disc, left");
  assert.equal(at(215, 130)[3], 0, "the pocket between ring and disc, right");
  assert.deepEqual(at(130, 120), [4, 20, 62, 255], "the visor, as it was");
  assert.deepEqual(at(130, 165), [10, 40, 105, 255], "the shaded underside, as it was");
  assert.equal(at(130, 100)[3], 255, "the disc");
  assert.equal(at(10, 130)[3], 255, "the ring");
  // Just outside the disc, over the background it was rendered on, the glow comes back as it was, in its blue.
  const [x, y] = [130, 74], g = at(x, y), a = g[3] / 255, bg = bgAt(y);
  assert.ok(a > 0.1 && a < 0.9, `the glow is partial (alpha ${a.toFixed(2)})`);
  assert.ok(g[2] > g[1] && g[1] > g[0], `the glow keeps its hue (${g.slice(0, 3)})`);
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(a * g[c] + (1 - a) * bg[c] - before[(y * w + x) * 4 + c]) < 6, `channel ${c} over the background`);
});

test("the core sprite: no navy about the figure, nothing of the floor glow, the visor and the shaded underside solid", () => {
  const img = PNG.sync.read(mascot.spriteOf(BASE)), alpha = (x, y) => img.data[(y * img.width + x) * 4 + 3];
  for (const [x, y] of [[5, 5], [1018, 1018], [512, 120], [120, 512], [512, 900]]) assert.equal(alpha(x, y), 0, `the background at ${x}, ${y}`);
  assert.ok(alpha(225, 578) < 40 && alpha(800, 470) < 40, "the pockets between ring and body");
  assert.ok(alpha(512, 785) < 20, "the floor glow");
  for (const [x, y] of [[501, 488], [512, 700], [512, 400]]) assert.equal(alpha(x, y), 255, `the figure at ${x}, ${y}`);
  assert.throws(() => mascot.cutOut(new Uint8ClampedArray(64 * 64 * 4).fill(255), 64, { ...mascot.MASCOT, size: 64 }), /visor/);
});

test("the model's answer is refused unless it is one change as JSON", () => {
  assert.deepEqual(parseChange(`\`\`\`json\n${JSON.stringify(CHANGE)}\n\`\`\``), CHANGE);
  assert.throws(() => parseChange("A cap would be nice."), /without a JSON object/);
  assert.throws(() => parseChange(JSON.stringify({ ...CHANGE, reason: " " })), /no "reason"/);
});

test("the plugin: its tools, its sprite for the figure, and a schedule that waits quietly without a key", async () => {
  const root = tmp(), tools = new Map(), tasks = [], warned = [], told = [];
  let look = null, key = null;
  await activate({
    id: "mascot-evolution",
    import: (rel) => import(pathToFileURL(path.resolve(rel)).href),
    secret: (name) => { assert.equal(name, "OPENAI_API_KEY"); return key; },
    settings: () => ({ cadence: "weekly", quality: "low" }),
    identity: { assistantName: () => "Kepler", languageName: () => "English" },
    db: async () => db,
    mascot: (fn) => { look = fn; },
    task: (t) => tasks.push(t),
    tool: (t) => tools.set(t.name, t),
    notify: async (n) => told.push(n),
    log: { info: () => {}, warn: (m) => warned.push(m), error: () => {} },
  }, { root, fetch: openai().fetch, ask: async () => JSON.stringify(CHANGE), keepPicture: (file) => ({ url: `/api/chat/pictures/${path.basename(file)}` }) });

  assert.deepEqual([...tools.keys()], ["mascotEvolve", "mascotLooks", "mascotUseLook"]);
  assert.ok([...tools.values()].every((t) => t.ownerOnly));
  assert.equal(look(), null);
  await tasks[0].run();
  await tasks[0].run();
  assert.equal(warned.length, 1);
  assert.match(warned[0], /no OpenAI key/);
  await assert.rejects(tools.get("mascotEvolve").handler({}), /OPENAI_API_KEY/);

  key = "sk-test-KEY";
  assert.match(await tools.get("mascotEvolve").handler({}), /New look #1/);
  assert.equal(look().id, "1");
  assert.deepEqual(told, [{ text: `I have a new look: ${CHANGE.reason}`, severity: "low", pictures: [{ url: "/api/chat/pictures/1.png", caption: CHANGE.change }] }]);
  assert.match(await tools.get("mascotLooks").handler({}), /Showing: look #1[\s\S]*#1 \(2026-/);
  assert.match(await tools.get("mascotUseLook").handler({ n: 0 }), /base mascot/);
  assert.equal(look(), null);
});

// ── the core's side ──

const serve = async (opts) => {
  const app = express();
  app.use("/api", createMascotRouter(opts));
  app.use((err, req, res, next) => res.status(500).json({ error: err.message }));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/api/mascot/sprite`;
};

test("the sprite endpoint: the core sprite without a look, a plugin's look with one, 304 while unchanged", async () => {
  let current = null;
  const sprite = path.join(tmp(), "1-sprite.png");
  fs.writeFileSync(sprite, mascot.spriteOf(BASE));
  const url = await serve({ looks: () => (current === undefined ? [] : [{ plugin: "mascot-evolution", fn: () => current }]) });

  current = undefined; // the plugin off: no contribution at all
  let res = await fetch(url);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Kepler-Mascot"), "base");
  assert.equal(res.headers.get("Content-Type"), "image/webp");
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(fs.readFileSync(mascot.CORE_SPRITE)));
  assert.equal((await fetch(url, { headers: { "If-None-Match": '"base"' } })).status, 304);

  current = null; // on, showing the base
  assert.equal((await fetch(url)).headers.get("X-Kepler-Mascot"), "base");

  current = { id: "1", file: sprite };
  res = await fetch(url, { headers: { "If-None-Match": '"base"' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Kepler-Mascot"), "mascot-evolution:1");
  assert.equal(res.headers.get("Content-Type"), "image/png");
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(fs.readFileSync(sprite)));
  assert.equal((await fetch(url, { headers: { "If-None-Match": '"mascot-evolution:1"' } })).status, 304);

  current = { id: "2", file: path.join(path.dirname(sprite), "2-sprite.png") };
  assert.equal((await fetch(url)).status, 500, "a look whose sprite is gone is an error, not the core sprite");
});

test("the sprite endpoint refuses two plugins giving the mascot a look", async () => {
  const url = await serve({ looks: () => [{ plugin: "a", fn: () => null }, { plugin: "b", fn: () => null }] });
  const res = await fetch(url);
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /more than one plugin.*a, b/);
});

test("a proactive message keeps its pictures for the conversation", async () => {
  await dispatchProactiveDecision({ decision: { message: "I have a new look.", severity: "low", sources: [], pictures: [{ url: "/api/chat/pictures/x.png", caption: "a cap" }] }, triggerSource: "plugin:mascot-evolution", cfg: { silentMode: true } });
  await dispatchProactiveDecision({ decision: { message: "Plain.", severity: "low", sources: [] }, triggerSource: "test", cfg: { silentMode: true } });
  const recent = recentProactiveMessages(10);
  const pictured = recent.find((m) => m.triggerSource === "plugin:mascot-evolution"), plain = recent.find((m) => m.message === "Plain.");
  assert.deepEqual(pictured.pictures, [{ url: "/api/chat/pictures/x.png", caption: "a cap" }]);
  assert.deepEqual(plain.pictures, []);
});
