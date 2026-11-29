// The sessions' routes (api/sessions.js) on the host's own sessions: what a session it does not run answers.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import createSessionsRouter from "../../api/sessions.js";

const app = express();
app.use(express.json());
app.use("/api", createSessionsRouter());
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

test("the slash commands of a session Kepler does not run: 404 with its reason", async () => {
  const res = await fetch(`${base}/api/sessions/no-such-key/commands`);
  assert.equal(res.status, 404);
  assert.match((await res.json()).error, /no session no-such-key/);
});
