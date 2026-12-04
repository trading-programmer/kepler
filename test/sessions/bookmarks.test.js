// What the owner pinned in a session's chat (assistant/sessionBookmarks.js) and the routes the tab pins through
// (api/sessions.js): kept per session id in one small file, written whole through a temp file, read again by the next
// Kepler; a pin keeps the first words of its item and its time for the list.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createBookmarks, firstLine } from "../../assistant/sessionBookmarks.js";
import createSessionsRouter from "../../api/sessions.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-bookmarks-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("a pin is kept per session in its file and read again by the next Kepler; pinned twice it stays one, the last one off takes the session out", () => {
  const file = path.join(dir, "session-bookmarks.json");
  const marks = createBookmarks({ file });
  const reply = { id: "m2:1", kind: "text", text: "## The seats\n\nThey live in the webview state.", at: "2026-11-02T17:44:02.000Z" };
  marks.pin("s-1", reply);
  marks.pin("s-1", { id: "u2", kind: "user", text: "Save after every seat change", at: "2026-11-03T09:12:40.000Z" });
  marks.pin("s-1", reply);
  marks.pin("s-2", { id: "x", kind: "text", text: "Other session", at: null });
  assert.deepEqual(marks.of("s-1").map((p) => [p.id, p.kind, p.text, p.at]), [
    ["m2:1", "text", "The seats", "2026-11-02T17:44:02.000Z"], ["u2", "user", "Save after every seat change", "2026-11-03T09:12:40.000Z"],
  ]);
  assert.ok(marks.of("s-1").every((p) => !Number.isNaN(Date.parse(p.pinnedAt))));
  assert.deepEqual(fs.readdirSync(dir), ["session-bookmarks.json"]); // the temp file renamed over it, none left

  const next = createBookmarks({ file }); // a restart
  assert.deepEqual(next.of("s-1"), marks.of("s-1"));
  next.unpin("s-1", "u2");
  next.unpin("s-1", "no-such-pin");
  next.unpin("s-2", "x");
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, "utf8"))), ["s-1"]);
  assert.deepEqual(createBookmarks({ file }).of("s-1").map((p) => p.id), ["m2:1"]);
  assert.deepEqual(createBookmarks({ file: null }).of("s-1"), []); // in memory only: nothing read
});

test("a pin is kept though Windows holds the fresh temp file for a moment (a scanner: EPERM); another failure still throws", (t) => {
  const file = path.join(dir, "held-bookmarks.json"), rename = fs.renameSync;
  let held = 2;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (held-- > 0) throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}'`), { code: "EPERM" });
    return rename(from, to);
  });
  const marks = createBookmarks({ file });
  marks.pin("s-1", { id: "u1", kind: "user", text: "Keep this", at: null });
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, "utf8"))), ["s-1"]);
  t.mock.method(fs, "renameSync", () => { throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }); });
  assert.throws(() => marks.pin("s-1", { id: "u2", kind: "user", text: "No room", at: null }), /ENOSPC/);
});

test("the words a pin keeps: the first line with words, without a heading's, list's or quote's marks, cut at 160", () => {
  assert.equal(firstLine("\n\n### Two ways out\n1. Save"), "Two ways out");
  assert.equal(firstLine("- **Fixed** the seats"), "**Fixed** the seats");
  assert.equal(firstLine("> quoted"), "quoted");
  assert.equal(firstLine(""), "");
  assert.equal(firstLine("x".repeat(200)).length, 160);
});

test("the routes: a key Kepler does not run is 404, a bookmark is { id, pinned } or refused", async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", createSessionsRouter());
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/sessions`;
  const post = (body) => fetch(`${base}/nope/bookmarks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const got = await fetch(`${base}/nope/bookmarks`);
  assert.deepEqual([got.status, (await got.json()).error], [404, "no session nope"]);
  assert.equal((await post({ id: "m1:0" })).status, 400);
  assert.equal((await post({ id: 7, pinned: true })).status, 400);
  assert.equal((await post({ id: "m1:0", pinned: true })).status, 404);
});
