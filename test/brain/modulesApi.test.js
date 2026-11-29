// The brain's module routes answer from the first request on: the Kepler view asks for the on-call overview
// right after a start, before the first brain cycle (30 s in) has discovered the modules — it got a 503.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import createBrainRouter from "../../api/brain.js";

const app = express();
app.use(express.json());
app.use("/api", createBrainRouter());
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
after(() => server.close());
const base = `http://127.0.0.1:${server.address().port}/api/brain/modules`;

test("the modules are listed before any brain cycle ran", async () => {
  const res = await fetch(base);
  assert.equal(res.status, 200);
  const names = (await res.json()).modules.map((m) => m.name);
  assert.ok(names.includes("onCall"), names.join(", "));
  assert.ok(names.includes("reflection"), names.join(", "));
});

test("a module that does not run here has no overview, whether or not the modules were discovered yet", async () => {
  const res = await fetch(`${base}/nope/overview?brief=1`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { running: false });
});
