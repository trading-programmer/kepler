// The orbit's desks as the host keeps them (assistant/orbitHost.js deskOf): the layouts a page saves, or nothing kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deskOf } from "../../assistant/orbitHost.js";

const COCKPIT = {
  band: { x: 1126, y: 0, w: 2560, h: null, z: 0 },
  "chat-0": { x: 3686, y: 10, w: 1422, h: 1200, z: 4 },
  "w-oncall": { x: 14, y: 12, w: 263, h: null, z: 2 },
  stations: { x: 1148, y: 16, w: null, h: null, z: 1 },
};
const DESKTOP = {
  "chat-0": { x: 64, y: 10, w: 1500, h: 900, z: 3, max: { x: 600, y: 40, w: 820, h: 760 } },
  "w-music": { x: 1240, y: 12, w: 300, h: null, z: 2 },
};
const DESK = { layouts: { cockpit: COCKPIT, desktop: DESKTOP }, chats: ["k1", null, "k3"], open: ["teams", "oncall"], popped: ["music", "plugin:weather:now"] };

test("a desk's layouts are kept as the page sent them, a maximized window's place before with it", () => {
  assert.deepEqual(deskOf(DESK), DESK);
});

test("a layout kept before there were two desks is the cockpit's, and nothing is out of the column", () => {
  const old = { rects: COCKPIT, chats: ["k1"], open: ["teams"] };
  assert.deepEqual(deskOf(old), { layouts: { cockpit: COCKPIT, desktop: {} }, chats: ["k1"], open: ["teams"], popped: [] });
});

// 2026-11-19: the Git station's desk window open, every save was refused — "git" was missing here.
test("every station the orbit opens on the desk is one a layout may hold", () => {
  const all = ["teams", "backlog", "oncall", "knowledge", "research", "news", "settings", "holodeck", "git", "media", "marketplace"];
  assert.deepEqual(deskOf({ ...DESK, open: all }).open, all);
});

test("what is no desk's layout is refused, not kept", () => {
  const desktop = (rects) => ({ ...DESK, layouts: { cockpit: COCKPIT, desktop: rects } });
  assert.throws(() => deskOf(null), /not a desk layout/);
  assert.throws(() => deskOf({ ...DESK, layouts: { cockpit: [], desktop: {} } }), /not a desk layout/);
  assert.throws(() => deskOf({ ...DESK, layouts: { cockpit: COCKPIT } }), /not a desk layout/); // the desktop's missing
  assert.throws(() => deskOf(desktop({ band: { x: "1", y: 0, w: 1, h: null, z: 0 } })), /not a desk layout/);
  assert.throws(() => deskOf(desktop({ band: { x: 1, y: 0, w: 1, z: 0 } })), /not a desk layout/); // h missing
  assert.throws(() => deskOf(desktop({ "chat-0": { x: 1, y: 0, w: 1, h: 1, z: 0, max: { x: 1 } } })), /not a desk layout/);
  assert.throws(() => deskOf({ ...DESK, chats: [1] }), /not a desk layout/);
  assert.throws(() => deskOf({ ...DESK, open: ["mail"] }), /not a desk layout/);
  assert.throws(() => deskOf({ ...DESK, popped: ["<script>"] }), /not a desk layout/);
});
