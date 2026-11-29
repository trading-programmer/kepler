// A muted Teams chat (core/db/teams.js, api/teamsTab.js): kept until heard again, its id what the proactive brain and
// the orbit leave out; the mute route refuses what is not a chat and a yes or no. In-memory database.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { setChatMuted, mutedChatIds } from "../../core/db.js";
import createTeamsTabRouter from "../../api/teamsTab.js";

test("muted until heard again; muting twice is muting once", () => {
  setChatMuted("19:a@thread.v2", true);
  setChatMuted("19:a@thread.v2", true);
  setChatMuted("19:b@thread.v2", true);
  assert.deepEqual([...mutedChatIds()].sort(), ["19:a@thread.v2", "19:b@thread.v2"]);
  setChatMuted("19:b@thread.v2", false);
  assert.deepEqual([...mutedChatIds()], ["19:a@thread.v2"]);
});

const app = express();
app.use(express.json());
app.use("/api", createTeamsTabRouter({}));
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
after(() => server.close());
const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/api/teams/mute`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("POST /api/teams/mute: a chat muted and heard again; no chat or no yes/no refused", async () => {
  assert.equal((await post({ chatId: "19:c@thread.v2", muted: true })).status, 200);
  assert.ok(mutedChatIds().has("19:c@thread.v2"));
  assert.equal((await post({ chatId: "19:c@thread.v2", muted: false })).status, 200);
  assert.ok(!mutedChatIds().has("19:c@thread.v2"));
  assert.equal((await post({ muted: true })).status, 400);
  assert.equal((await post({ chatId: "19:c@thread.v2", muted: "yes" })).status, 400);
});
