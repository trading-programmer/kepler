// A round drawn (assistant/roundSketch.js, the chat's Draw on a turn's Done line): what the model is told of the round,
// the SVG taken from its answer, and the picture kept and handed to the round. The host, the model and the browser are
// the test's own stand-ins: nothing is launched, no model is asked.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sketchQuestion, svgOf, drawRound } from "../../assistant/roundSketch.js";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 600"><text x="20" y="40">Orders to the export job</text></svg>';
const story = (over = {}) => ({
  n: 3, prompt: "Export only paid orders", texts: ["Looking at the export.", "Now the export sends only paid orders."],
  files: [{ path: "src/OrderExport.cs", status: "M", adds: 12, dels: 4 }, { path: "docs/export.md", status: "A", adds: 30, dels: 0 }],
  commits: ["Export only paid orders"], filesError: null, title: "Shop", ...over,
});

test("the model is told the round: its request, the session's words (their end when long), its files and commits", () => {
  const q = sketchQuestion(story());
  assert.match(q, /Session: Shop/);
  assert.match(q, /What was asked in round 3:\nExport only paid orders/);
  assert.match(q, /Now the export sends only paid orders\./);
  assert.match(q, /- src\/OrderExport\.cs \(M, \+12 −4\)\n- docs\/export\.md \(A, \+30 −0\)/);
  assert.match(q, /Its commits:\n- Export only paid orders/);
  const long = sketchQuestion(story({ texts: ["start " + "x".repeat(20000) + " the end"], commits: [] }));
  assert.match(long, /…x+ the end/);
  assert.doesNotMatch(long, /start/);
  assert.doesNotMatch(long, /Its commits/);
  assert.match(sketchQuestion(story({ files: [], filesError: "no round 3 kept" })), /Files it changed:\n\(not known: no round 3 kept\)/);
  assert.match(sketchQuestion(story({ prompt: "" })), /\(the session went on by itself\)/);
});

test("the SVG is the one in the answer, fenced or not; an answer without one is said", () => {
  assert.equal(svgOf(SVG), SVG);
  assert.equal(svgOf(`Here it is:\n\`\`\`svg\n${SVG}\n\`\`\``), SVG);
  assert.throws(() => svgOf("I would draw two boxes."), /without a drawing/);
});

function fakes(over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-rsk-")), set = [], asked = [], drawnDirs = [];
  const host = {
    roundAt: (key, id) => { assert.deepEqual([key, id], ["k1", "r9"]); return { n: 3, promptId: "p3" }; },
    roundStory: async () => story(),
    setRoundSketch: (key, n, sketch) => set.push({ key, n, sketch }),
    ...over.host,
  };
  const llm = over.llm ?? (async (args) => { asked.push(args); return { text: `\`\`\`svg\n${SVG}\n\`\`\`` }; });
  const render = async (svg) => {
    assert.equal(svg, SVG);
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-rsk-draw-"));
    drawnDirs.push(d);
    fs.writeFileSync(path.join(d, "sketch.png"), PNG);
    return { file: path.join(d, "sketch.png"), dir: d };
  };
  return { dir, set, asked, drawnDirs, deps: { host, llm, model: () => "claude-opus-5-5", render, dir } };
}

test("drawn: the round's story to the model, its SVG rendered, the picture kept under its own name and handed to the round", async () => {
  const f = fakes();
  const r = await drawRound({ key: "k1", id: "r9" }, f.deps);
  assert.equal(f.asked[0].caller, "round-sketch");
  assert.equal(f.asked[0].model, "claude-opus-5-5");
  assert.match(f.asked[0].systemInstruction, /the idea, not a file list/);
  assert.match(f.asked[0].question, /Export only paid orders/);
  const [kept] = fs.readdirSync(f.dir);
  assert.match(kept, /^[0-9a-f-]{36}\.png$/);
  assert.deepEqual(fs.readFileSync(path.join(f.dir, kept)), PNG);
  assert.deepEqual(r, { n: 3, promptId: "p3", sketch: { path: path.join(f.dir, kept), caption: "Round 3: Export only paid orders", at: r.sketch.at } });
  assert.deepEqual(f.set, [{ key: "k1", n: 3, sketch: r.sketch }]);
  assert.equal(fs.existsSync(f.drawnDirs[0]), false, "the drawing's own folder removed");
});

test("refused with a reason: no item named, a round with nothing to draw from, an answer without a drawing — nothing kept", async () => {
  const f = fakes();
  await assert.rejects(drawRound({ key: "k1" }, f.deps), { status: 400 });
  const empty = fakes({ host: { roundStory: async () => story({ prompt: "", texts: [], files: [] }) } });
  await assert.rejects(drawRound({ key: "k1", id: "r9" }, empty.deps), { status: 409, message: /round 3 left nothing to draw from/ });
  const vague = fakes({ llm: async () => ({ text: "Two boxes and an arrow." }) });
  await assert.rejects(drawRound({ key: "k1", id: "r9" }, vague.deps), /without a drawing/);
  for (const x of [f, empty, vague]) { assert.deepEqual(x.set, []); assert.deepEqual(fs.readdirSync(x.dir), []); }
});
