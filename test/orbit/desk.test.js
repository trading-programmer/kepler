// The orbit's desks as the host keeps them (assistant/orbitHost.js deskOf): the layouts a page saves, or nothing kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deskOf, savedDesk, savedWidgets } from "../../assistant/orbitHost.js";

const COCKPIT = {
  "chat-0": { x: 400, y: 104, w: 520, h: 1180, z: 4, auto: true },
  "chat-1": { x: 3686, y: 10, w: 1422, h: 1200, z: 2 },
};
const DESKTOP = {
  "chat-0": { x: 64, y: 10, w: 1500, h: 900, z: 3, max: { x: 600, y: 40, w: 820, h: 760 } },
};
const WIDGETS = { cockpit: null, desktop: { music: { x: "r", dx: 56, y: "b", dy: 226, size: "s" }, "plugin:weather:now": { x: "c", dx: -40, y: "m", dy: 0, size: "l" } } };
const DESK = { layouts: { cockpit: COCKPIT, desktop: DESKTOP }, widgets: WIDGETS, chats: ["k1", null, "k3"], open: ["teams", "oncall"] };

test("a desk's layouts are kept as the page sent them, a maximized window's place before with it", () => {
  assert.deepEqual(deskOf(DESK), DESK);
});

test("a layout from before the widgets had places of their own says so: it comes without any, its widgets' windows aside", () => {
  const old = { layouts: { cockpit: { band: { x: 1126, y: 0, w: 2560, h: null, z: 0 } }, desktop: {} }, chats: ["k1"], open: ["teams"], popped: ["music"] };
  assert.deepEqual(deskOf(old), { layouts: old.layouts, chats: ["k1"], open: ["teams"] });
  assert.deepEqual(deskOf({ rects: DESKTOP, chats: ["k1"], open: [] }), { layouts: { cockpit: DESKTOP, desktop: {} }, chats: ["k1"], open: [] }, "and one from before there were two desks is the ultrawide's");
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
  const widget = (id, w) => ({ ...DESK, widgets: { cockpit: null, desktop: { [id]: w } } }), there = WIDGETS.desktop.music;
  assert.throws(() => deskOf(widget("<script>", there)), /not a desk layout/);
  assert.throws(() => deskOf(widget("music", { ...there, size: "xl" })), /not a desk layout/);
  assert.throws(() => deskOf(widget("music", { ...there, x: 12 })), /not a desk layout/);
  assert.throws(() => deskOf({ ...DESK, widgets: { desktop: {} } }), /not a desk layout/); // the ultrawide's missing
});

test("the widgets' places are saved on their own: a page that opened a window takes nothing back", () => {
  const moved = savedWidgets(DESK, "desktop", { music: { x: "l", dx: 56, y: "t", dy: 124, size: "m" } });
  assert.deepEqual([moved.widgets.desktop.music.x, moved.widgets.cockpit, moved.open], ["l", null, DESK.open]);
  assert.deepEqual(savedDesk(moved, { ...DESK, open: ["settings"] }).widgets, moved.widgets, "the other page still had the old places");
  const { widgets, ...before } = DESK;
  assert.deepEqual(savedDesk(moved, before).widgets, moved.widgets, "and one from before the widgets' places knows none");
  assert.deepEqual(savedDesk(null, DESK), DESK);
  assert.equal(savedDesk({ ...before }, before).widgets, undefined, "a layout from before them stays one");
  assert.deepEqual(savedWidgets(null, "cockpit", null).widgets, { cockpit: null, desktop: null });
  assert.throws(() => savedWidgets(DESK, "phone", null), /no such desk/);
  assert.throws(() => savedWidgets(DESK, "desktop", { music: { x: 1 } }), /not a desk layout/);
});
