// The orbit by word (assistant/tools/orbit.js, assistant/orbitPlugins.js askPages): a place opened, a widget moved — the
// open pages are asked, the one that did it answers for all; none open is said, and what there is instead of what was not found.
import { test } from "node:test";
import assert from "node:assert/strict";
import { askPages, joinBroadcasts, pageAnswered } from "../../assistant/orbitPlugins.js";
import tools from "../../assistant/tools/orbit.js";

const handler = (name) => tools.find((t) => t.name === name).handler;

test("no orbit open: said at once, nothing waited for", async () => {
  assert.equal(await askPages({ type: "orbit:go", place: "Backlog" }), null);
  assert.match(await handler("orbitOpen")({ place: "Backlog" }), /No orbit is open/);
});

test("the page that has it answers, whatever another says; its words go to the page as it takes them", async () => {
  const got = [], leave = [joinBroadcasts((m) => { got.push(m); setImmediate(() => pageAnswered({ rid: m.rid, ok: false, names: ["Settings"] })); }),
    joinBroadcasts((m) => setTimeout(() => pageAnswered({ rid: m.rid, ok: true, name: "Music", names: ["Music"] }), 20))];
  assert.equal(await handler("orbitWidget")({ widget: "music", side: "right", size: "small" }), "Music is where it was asked for.");
  assert.deepEqual({ ...got[0], rid: null }, { type: "orbit:widget", widget: "music", size: "s", x: "r", y: null, away: false, rid: null });
  await handler("orbitWidget")({ widget: "music", height: "middle", side: "middle" });
  assert.deepEqual([got[1].x, got[1].y, got[1].size], ["c", "m", null], "what was not said stays as it is");
  assert.equal(await handler("orbitWidget")({ widget: "music", remove: true }), "Music is off the orbit.");
  for (const f of leave) f();
});

test("what is not there: the names there are", async () => {
  const leave = joinBroadcasts((m) => setImmediate(() => pageAnswered({ rid: m.rid, ok: false, names: ["Teams", "Backlog"] })));
  assert.deepEqual(await askPages({ type: "orbit:go", place: "x" }, { ms: 60 }), { ok: false, name: "", note: "", names: ["Teams", "Backlog"] });
  leave();
  pageAnswered({ rid: "o999", ok: true }); // too late, or nobody's: nothing happens
});
