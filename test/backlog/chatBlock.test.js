// the owner's chat sees their own backlog: the open stories of the default board, now first, with the
// epic's name and the text's first line; nothing where the backlog is off. In-memory database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { DEFAULT_BOARD, addEpic, addItem, editItem, backlogChatBlock } from "../../assistant/localBacklog.js";
import backlogTools from "../../assistant/tools/backlog.js";

const cfg = getConfig();
const tool = (name) => backlogTools.find((t) => t.name === name).handler;

test("the chat block lists open stories, now before next before later, and leaves done ones out", () => {
  cfg.backlog = { enabled: true };
  assert.match(backlogChatBlock(), /write up for later[\s\S]*- none open$/);
  addEpic(DEFAULT_BOARD, { key: "RENO", name: "Renovation" });
  addItem(DEFAULT_BOARD, { epic: "RENO", title: "Clad the wall", desc: "Saving up first.", horizon: "later" });
  addItem(DEFAULT_BOARD, { epic: "RENO", title: "New curtains — arrive 2026-09-29", desc: "Ordered.\nSecond line.", horizon: "now" });
  const done = addItem(DEFAULT_BOARD, { epic: "RENO", title: "Paint the door", desc: "", horizon: "next" });
  editItem(DEFAULT_BOARD, done.id, { status: "done" });

  const block = backlogChatBlock();
  assert.match(block, /=== BACKLOG ===/);
  assert.ok(block.indexOf("RENO-02 New curtains") < block.indexOf("RENO-01 Clad the wall"));
  assert.match(block, /\[now\] RENO-02 New curtains — arrive 2026-09-29 \(Renovation\) — Ordered\. \(\+1 lines\)$/m);
  assert.match(block, /RENO-01 Clad the wall \(Renovation\) — Saving up first\.$/m);
  assert.doesNotMatch(block, /Second line|Paint the door/);

  cfg.backlog = { enabled: false };
  assert.equal(backlogChatBlock(), "");
});

test("the chat tools add a story (a new epic with its name) and tick one off", async () => {
  cfg.backlog = { enabled: true };
  assert.match(await tool("addBacklogItem")({ epic: "car", title: "Brakes" }), /No epic CAR\. Existing: RENO \(Renovation\)/);
  assert.equal(await tool("addBacklogItem")({ epic: "car", epicName: "Car", title: "Brakes — October 2026" }), "Added CAR-01 [next] Brakes — October 2026");
  assert.equal(await tool("updateBacklogItem")({ id: "car-01", done: true }), "CAR-01 is done: Brakes — October 2026");
  assert.doesNotMatch(backlogChatBlock(), /CAR-01/);
  assert.match(await tool("updateBacklogItem")({ id: "CAR-01" }), /Nothing to change/);
});

test("readBacklogItem gives a story's whole text, which the block cuts to its first line", async () => {
  cfg.backlog = { enabled: true };
  addEpic(DEFAULT_BOARD, { key: "TRIP", name: "Holidays" });
  addItem(DEFAULT_BOARD, { epic: "TRIP", title: "Pack for Bari — by 2026-10-06", desc: "- Socks\n- Flip-flops\n- Sunglasses", horizon: "now" });
  assert.match(backlogChatBlock(), /TRIP-01 Pack for Bari — by 2026-10-06 \(Holidays\) — - Socks \(\+2 lines\)$/m);
  assert.equal(await tool("readBacklogItem")({ id: "trip-01" }), "TRIP-01 [now] Pack for Bari — by 2026-10-06 (Holidays)\n- Socks\n- Flip-flops\n- Sunglasses");
  assert.equal(await tool("readBacklogItem")({ id: "TRIP-09" }), "No story TRIP-09.");
});
