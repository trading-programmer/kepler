// Kepler's own backlog (assistant/localBacklog.js, api/backlog.js): the routes of the owner's view, the rules it edits
// by, and the story-level Jira link. In-memory database (node --test).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import db from "../../core/db.js";
import createBacklogRouter from "../../api/backlog.js";
import { addEpic, addItem, editItem, removeItem, removeEpic, editEpic } from "../../assistant/localBacklog.js";

const app = express();
app.use(express.json());
app.use("/api", createBacklogRouter());
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
after(() => server.close());
const base = `http://127.0.0.1:${server.address().port}/api`;

test("the view's routes: the board and a new story", async () => {
  addEpic("t1", { key: "BILL", name: "Billing frontend" });
  addItem("t1", { epic: "BILL", title: "Hash route tests" });
  const view = await (await fetch(`${base}/backlog-admin/t1`)).json();
  assert.deepEqual(view.epics.map((e) => e.key), ["BILL"]);
  assert.equal(view.items.length, 1);
  const res = await fetch(`${base}/backlog-admin/t1/items`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ epic: "BILL", title: "From the view", horizon: "next" }) });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).id, "BILL-02");
  assert.equal((await fetch(`${base}/backlog/t1`)).status, 404); // no agent contract any more
});

const PAST = "2026-09-01T08:00:00.000Z";
test("the owner's view: stories keep their epic and id, epics go only empty, ids are never reused", () => {
  addEpic("t2", { key: "ops", name: "Ops tooling" }); // upper-cased
  assert.throws(() => addEpic("t2", { key: "OPS", name: "again" }), /exists/);
  assert.throws(() => addEpic("t2", { key: "o", name: "x" }), /2-10 capital letters/);
  assert.throws(() => addItem("t2", { epic: "NOPE", title: "x" }), /no epic "NOPE"/);
  assert.throws(() => addItem("t2", { epic: "OPS", title: "" }), /title required/);
  assert.throws(() => addItem("t2", { epic: "OPS", title: "x", horizon: "someday" }), /horizon/);
  const a = addItem("t2", { epic: "OPS", title: "First" });
  const b = addItem("t2", { epic: "OPS", title: "Second", horizon: "now", kind: "content", size: "S" });
  assert.deepEqual([a.id, b.id, b.kind, b.size], ["OPS-01", "OPS-02", "content", "S"]);
  assert.equal(editItem("t2", "OPS-01", { horizon: "next", assignee: "Alex", order: 0.5 }).horizon, "next");
  assert.throws(() => editItem("t2", "OPS-01", { epic: "BILL" }), /stays in its epic/);
  assert.notEqual(editItem("t2", "OPS-02", { status: "done" }).doneAt, null);
  db.prepare(`UPDATE backlog_items SET doneAt = ? WHERE board = 't2' AND id = 'OPS-02'`).run(PAST); // done days ago
  assert.equal(editItem("t2", "OPS-02", { title: "Second, typo fixed", status: "done" }).doneAt, PAST); // an edit keeps the day it was done
  assert.equal(editItem("t2", "OPS-02", { status: "open" }).doneAt, null);
  assert.throws(() => removeEpic("t2", "OPS"), /still has stories/);
  removeItem("t2", "OPS-02");
  assert.equal(addItem("t2", { epic: "OPS", title: "Third" }).id, "OPS-03"); // OPS-02 is not handed out again
  assert.equal(editEpic("t2", "OPS", { name: "Ops" }).name, "Ops");
  assert.throws(() => addEpic("T 2", { key: "X1", name: "x" }), /board/);
});

test("a story is linked to a Jira story or not", () => {
  // One epic for a theme: stories of the real Jira epic and checks of the owner's own side by side.
  addEpic("t3", { key: "AMCON", name: "America Consolidation" });
  const linked = addItem("t3", { epic: "AMCON", title: "Consolidate the US stages", link: "proj-75709" });
  assert.deepEqual([linked.id, linked.link], ["AMCON-01", "PROJ-75709"]);
  const own = addItem("t3", { epic: "AMCON", title: "Check that the US DNS records are right" });
  assert.deepEqual([own.id, own.link], ["AMCON-02", null]);
  assert.throws(() => addItem("t3", { epic: "AMCON", title: "x", link: "not a key" }), /link: a Jira story's key/);
});
