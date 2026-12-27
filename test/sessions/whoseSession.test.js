// What the orbit's list holds: the owner's sessions. A run some program started is none of them, and the assistant's own is marked as his and
// stays, whoever asks to end it (api/sessions.js, media/keplers.js).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import express from "express";

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "whose-")), PROJECT = path.join(HOME, ".claude", "projects", "C--Work-billing");
process.env.HOME = process.env.USERPROFILE = HOME; // where the transcripts are looked for (assistant/sessionHost.js)
const { default: createSessionsRouter } = await import("../../api/sessions.js"), { ingest } = await import("../../assistant/deck.js"), { getConfig } = await import("../../core/config.js");
getConfig().sessions = { ...getConfig().sessions, userConfig: true };
const app = express();
app.use(express.json());
app.use("/api", createSessionsRouter());
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); }), base = `http://127.0.0.1:${server.address().port}/api`;
after(() => { server.closeAllConnections(); server.close(); });

const transcript = (id, entrypoint) => fs.writeFileSync(path.join(PROJECT, `${id}.jsonl`), `${JSON.stringify({ type: "user", entrypoint, sessionId: id, cwd: "C:\\Work\\billing", message: { role: "user", content: "x" } })}\n`);
const hook = (session) => ingest({ hook_event_name: "UserPromptSubmit", session_id: session, cwd: "C:\\Work\\billing", prompt: `job of ${session}` });
// The first list a page gets.
async function listed() {
  const cut = new AbortController(), res = await fetch(`${base}/sessions/orbit/stream`, { signal: cut.signal });
  let text = "";
  for await (const chunk of res.body) { text += Buffer.from(chunk).toString(); if (/\n\n/.test(text)) break; }
  cut.abort();
  return JSON.parse(/data: (.*)/.exec(text)[1]).sessions;
}

test("a fresh computer: Claude Code has written no transcript yet, and the list comes all the same", async () => {
  hook("first-1");
  assert.ok(Array.isArray(await listed()));
  fs.mkdirSync(PROJECT, { recursive: true });
});

test("a run a program started is not in the list; the panel's and the terminal's are", async () => {
  for (const [id, by] of [["panel-1", "claude-vscode"], ["term-1", "cli"], ["job-1", "sdk-cli"], ["job-2", "sdk-ts"]]) { transcript(id, by); hook(id); }
  assert.deepEqual((await listed()).filter((s) => s.kind === "panel").map((s) => s.sessionId).sort(), ["panel-1", "term-1"]);
});

test("just begun, before its transcript says who it is, it waits for that instead of showing up for a moment", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  hook("new-1");
  const there = async () => (await listed()).some((s) => s.sessionId === "new-1");
  assert.equal(await there(), false);
  t.mock.timers.tick(21_000);
  assert.equal(await there(), true, "still nothing known of it: rather shown than lost");
  transcript("new-1", "sdk-cli");
  assert.equal(await there(), false);
});

const window = {};
vm.runInNewContext(fs.readFileSync(new URL("../../vscode-extension/media/keplers.js", import.meta.url), "utf8"), { window, setTimeout, clearTimeout });

test("the assistant's session is a button in his Kepler's head, there and here, and none where there is no such session", () => {
  const own = (key, status) => ({ key, sessionId: key, title: "Nova", owner: true, kind: "kepler", status }), data = (...sessions) => ({ sessions, gauges: [], lines: [] });
  const many = window.KeplerMany({ app: { guest: "", toGuest() {} }, esc: String, own: () => data({ key: "k1", title: "Billing", status: "idle" }, own("k2", "working")), redraw() {}, sheet() {} });
  many.take({ main: "a", self: { id: "a", name: "Juno" }, others: [{ id: "b", name: "Milo", state: "on", data: data(own("k9", "dormant")) }, { id: "c", name: "Vega", state: "on", data: data() }] });
  const [a, b, c] = many.keplers().map((k) => many.head(k));
  assert.match(a, /^<button type="button" class="o-own working" data-assistant="k2" title="Nova's own session: at work"[^>]*>N<i><\/i><\/button><button type="button" class="t-kh"/);
  assert.match(b, /^<button type="button" class="o-own dormant" data-assistant="b\|k9"[^>]*>N<\/button>/, "asleep: no dot");
  assert.doesNotMatch(c, /data-assistant/);
});
