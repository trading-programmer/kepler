// The "what else changes" hints the atlas scores (atlas_hints, assistant/atlas/index.js scoreHints) come from every
// place that gives one: the chat's tool, the knowledge MCP server's atlas_changes_with (reported with its call, POST
// /api/knowledge/calls — the server's database is read-only) and a round's map in the diff viewer (sessionHost.js).
// One per call or round. core/db.js is in memory under node --test; the graph is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import db, { readOpenAtlasHints, replaceAtlasGraph } from "../../core/db.js";
import { invalidateAtlas } from "../../assistant/atlas/index.js";
import { recordKnowledgeCall } from "../../assistant/knowledgeCalls.js";
import { recordRoundHint } from "../../assistant/sessionHost.js";
import createKnowledgeRouter from "../../api/knowledge.js";

const TOTAL = "code:shop/src/cart/total.js", PRICE = "code:shop/src/cart/price.js", TAX = "code:shop/src/cart/tax.js";
const node = (key, p) => ({ key, repo: "shop", kind: "file", path: p, name: p.split("/").pop(), commits: 10, lastChangedAt: "2026-11-20", activation: 10 });
await replaceAtlasGraph({
  files: { shop: [["src/cart/total.js", TOTAL], ["src/cart/price.js", PRICE], ["src/cart/tax.js", TAX]] },
  nodes: [node(TOTAL, "src/cart/total.js"), node(PRICE, "src/cart/price.js"), node(TAX, "src/cart/tax.js")],
  edges: [], changed: [], members: [], clusters: [], events: [], at: new Date().toISOString(),
});
invalidateAtlas();
const hints = (context) => readOpenAtlasHints().filter((h) => h.context === context);
const call = (input, hint, cwd = "C:/Work/shop") => ({ tool: "atlas_changes_with", cwd, input, chars: 120, empty: false, ms: 9, hint });

test("atlas_changes_with's answer is kept as a hint with its call, once a day per folder and units", async () => {
  recordKnowledgeCall(call({ paths: ["src/cart/total.js"] }, { query: [TOTAL], predicted: [PRICE, TAX] }));
  recordKnowledgeCall(call({ paths: ["./src/cart/total.js"] }, { query: [TOTAL], predicted: [PRICE, TAX] })); // asked again
  recordKnowledgeCall(call({ paths: ["src/cart/total.js"] }, { query: [TOTAL], predicted: [PRICE] }, "C:/Work/shop-worker")); // another session's folder
  recordKnowledgeCall(call({ paths: ["src/cart"] }, { query: [TOTAL, PRICE], predicted: [] })); // nothing ties to it: a hint all the same, as the chat's
  assert.deepEqual(hints("mcp").map((h) => [h.query, h.predicted]), [[[TOTAL], [PRICE, TAX]], [[TOTAL], [PRICE]], [[TOTAL, PRICE], []]]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM knowledge_calls WHERE tool = 'atlas_changes_with'").get().n, 4, "every call is counted");
  assert.ok(hints("mcp").every((h) => /^mcp:\d{4}-\d{2}-\d{2}:[0-9a-f]{16}$/.test(h.taskId)));

  // A hint is atlas_changes_with's alone, of unit keys; a refused report writes nothing.
  const before = db.prepare("SELECT COUNT(*) AS n FROM knowledge_calls").get().n;
  assert.throws(() => recordKnowledgeCall({ ...call({}, { query: [TOTAL], predicted: [] }), tool: "atlas_lookup" }), /hint: atlas_changes_with's/);
  assert.throws(() => recordKnowledgeCall(call({}, { query: [], predicted: [PRICE] })), /hint:/);
  assert.throws(() => recordKnowledgeCall(call({}, { query: [TOTAL], predicted: "code:shop/x" })), /hint:/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM knowledge_calls").get().n, before);

  // Through the route the MCP server posts to.
  const app = express().use(express.json()).use("/api", createKnowledgeRouter());
  const server = app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/knowledge/calls`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(call({ paths: ["src/cart/tax.js"] }, { query: [TAX], predicted: [TOTAL] })),
    });
    assert.equal(res.status, 200);
  } finally {
    server.close();
  }
  assert.deepEqual(hints("mcp").at(-1).query, [TAX]);
});

test("a round's hints are kept once, its changed files as the atlas's units", async () => {
  const files = [{ repo: "shop", path: "src/cart/total.js" }, { repo: "shop", path: "docs/cart.md" }]; // the doc is no unit
  await recordRoundHint({ round: "s-1:3", files, predicted: [PRICE] });
  await recordRoundHint({ round: "s-1:3", files, predicted: [PRICE, TAX] }); // the same round read again after a restart
  await recordRoundHint({ round: "s-1:4", files, predicted: [TAX] });
  await recordRoundHint({ round: "s-1:5", files: [{ repo: "shop", path: "docs/cart.md" }], predicted: [TAX] }); // no unit: no hint
  await recordRoundHint({ round: "s-1:6", files, predicted: [] }); // nothing shown: no hint
  assert.deepEqual(hints("round").map((h) => [h.taskId, h.query, h.predicted]), [["round:s-1:3", [TOTAL], [PRICE]], ["round:s-1:4", [TOTAL], [TAX]]]);
});
