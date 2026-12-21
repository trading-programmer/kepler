// Pictures the assistant shows in the owner's conversation (assistant/chatPictures.js, the showPicture tool): kept under
// their own folder with a fresh name, refused with a reason, served only by that name behind the access guard, sent
// live down the voice stream and kept with the turn's memory entry.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import createChatRouter from "../../api/chat.js";
import { createAccessGuard } from "../../core/access.js";
import { keepPicture, keptPicture, presentPicture, listenForPictures, MAX_PICTURE_MB } from "../../assistant/chatPictures.js";
import { channelTools, frontDeskTools, toolRegistry } from "../../assistant/tools/index.js";
import { ownerTurn } from "../../assistant/ownerSession.js";

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `kepler-${p}-`));
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const src = tmp("pic-src");
const pngFile = path.join(src, "chart.PNG");
fs.writeFileSync(pngFile, PNG);

test("a picture is copied under its folder with a fresh name; the original stays", () => {
  const dir = tmp("pics");
  const kept = keepPicture(pngFile, { dir });
  assert.match(kept.name, /^[0-9a-f-]{36}\.png$/);
  assert.equal(kept.url, `/api/chat/pictures/${kept.name}`);
  assert.equal(kept.contentType, "image/png");
  assert.deepEqual(fs.readFileSync(path.join(dir, kept.name)), PNG);
  assert.ok(fs.existsSync(pngFile));
  const jpeg = path.join(src, "photo.jpeg");
  fs.writeFileSync(jpeg, PNG);
  assert.match(keepPicture(jpeg, { dir }).name, /\.jpg$/, "one extension per type");
});

test("refused with a reason: no path, relative, not a picture, missing, a folder, empty, too large", () => {
  const dir = tmp("pics");
  assert.throws(() => keepPicture(undefined, { dir }), /'path' must be/);
  assert.throws(() => keepPicture("chart.png", { dir }), /must be absolute/);
  const txt = path.join(src, "notes.txt");
  fs.writeFileSync(txt, "hi");
  assert.throws(() => keepPicture(txt, { dir }), /not a picture the app shows/);
  assert.throws(() => keepPicture(path.join(src, "gone.png"), { dir }), /no such file/);
  const folder = path.join(src, "folder.png");
  fs.mkdirSync(folder);
  assert.throws(() => keepPicture(folder, { dir }), /not a file/);
  const empty = path.join(src, "empty.png");
  fs.writeFileSync(empty, "");
  assert.throws(() => keepPicture(empty, { dir }), /empty/);
  const big = path.join(src, "big.png");
  fs.writeFileSync(big, "");
  fs.truncateSync(big, MAX_PICTURE_MB * 1024 * 1024 + 1);
  assert.throws(() => keepPicture(big, { dir }), new RegExp(`more than ${MAX_PICTURE_MB} MB`));
  assert.deepEqual(fs.readdirSync(dir), [], "nothing refused was kept");
});

test("shown only while a turn listens; a caption goes along trimmed", () => {
  const dir = tmp("pics");
  assert.throws(() => presentPicture({ path: pngFile }, { dir }), /no conversation turn/);
  const seen = [];
  const stop = listenForPictures((p) => seen.push(p));
  const shown = presentPicture({ path: pngFile, caption: "  The build times  " }, { dir });
  stop();
  assert.deepEqual(seen, [shown]);
  assert.equal(shown.caption, "The build times");
  assert.throws(() => presentPicture({ path: pngFile }, { dir }), /no conversation turn/);
});

test("two turns at once: the later gets the pictures, and when it ends the earlier has them again", () => {
  const dir = tmp("pics2");
  const session = [], quick = [];
  const stopSession = listenForPictures((p) => session.push(p));
  const stopQuick = listenForPictures((p) => quick.push(p));
  const during = presentPicture({ path: pngFile }, { dir });
  stopQuick();
  const after = presentPicture({ path: pngFile }, { dir }); // threw "no conversation turn" while the session's still ran
  stopSession();
  assert.deepEqual([quick, session], [[during], [after]]);
  assert.throws(() => presentPicture({ path: pngFile }, { dir }), /no conversation turn/);
});

test("showPicture is the owner session's only: not the owner's other channels, not the front desk, not colleagues", () => {
  assert.ok(toolRegistry().some((t) => t.name === "showPicture"));
  assert.ok(channelTools({ isDashboard: true, ownerSession: true }).some((t) => t.name === "showPicture"));
  assert.ok(!channelTools({ isDashboard: true }).some((t) => t.name === "showPicture"));
  assert.ok(!channelTools({ isDashboard: false }).some((t) => t.name === "showPicture"));
  assert.ok(!frontDeskTools().some((t) => t.name === "showPicture"));
});

test("the owner session's turn collects what it shows and hands each on", async () => {
  const watchers = new Set();
  const meta = { key: "k1", owner: true, status: "idle", sessionId: null };
  const host = {
    list: () => [meta], dormant: () => [], start: async () => meta,
    onChange: (fn) => { watchers.add(fn); return () => watchers.delete(fn); },
    send: () => "u1",
    inBackground: () => false, // no helper runs on past the turn (assistant/ownerSession.js reports one as a job)
  };
  const emit = (event, data) => { for (const fn of watchers) fn("k1", event, data); };
  const handed = [];
  const done = ownerTurn({ text: "show me the chart", onPicture: (p) => handed.push(p) }, { host, stateFile: path.join(tmp("owner"), "s.json") });
  await new Promise((r) => setImmediate(r));
  const shown = presentPicture({ path: pngFile, caption: "Chart" }, { dir: tmp("pics") });
  emit("item", { id: "a", kind: "text", text: "Here it is." });
  emit("item", { id: "r", kind: "result", ok: true });
  const r = await done;
  assert.deepEqual(r.pictures, [shown]);
  assert.deepEqual(handed, [shown]);
  assert.throws(() => presentPicture({ path: pngFile }, { dir: tmp("pics") }), /no conversation turn/, "the turn is over: nobody listens");
});

// The route and the stream, through the real access guard with every caller made remote.
const TOKEN = "t0ken-for-tests";
const picturesDir = tmp("served");
const kept = keepPicture(pngFile, { dir: picturesDir });
const remembered = [];
const app = express();
app.use((req, _res, next) => { Object.defineProperty(req.socket, "remoteAddress", { value: "192.168.1.20", configurable: true }); next(); });
app.use(createAccessGuard({ port: 0, token: () => TOKEN }));
app.use(express.json());
app.use("/api", createChatRouter({
  cfg: {},
  picturesDir,
  remember: (chatId, entry) => remembered.push({ chatId, entry }),
  ask: async (_question, ctx) => {
    const picture = { url: kept.url, caption: "Chart" };
    ctx.onPicture(picture);
    // A mechanical tool keeps the turn out of the knowledge net's distillation (no model is reached from a test).
    return { text: "Here is the chart.", toolsUsed: ["listAvailableRepos"], toolDetails: [], via: "session", pictures: [picture] };
  },
}));
const server = app.listen(0);
after(() => server.close());
const base = () => `http://127.0.0.1:${server.address().port}/api`;
const auth = { Authorization: `Bearer ${TOKEN}` };

test("served with its type to a caller with the token; refused without, by any other name, or when gone", async () => {
  const ok = await fetch(`${base()}${kept.url.slice(4)}`, { headers: auth });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await ok.arrayBuffer()), PNG);
  assert.equal((await fetch(`${base()}${kept.url.slice(4)}`)).status, 401);
  for (const name of ["..%2F..%2Fpackage.json", "..%5Csecrets.env", `${kept.name}.txt`, kept.name.toUpperCase(), "x.png"]) {
    assert.equal((await fetch(`${base()}/chat/pictures/${name}`, { headers: auth })).status, 400, name);
  }
  assert.equal((await fetch(`${base()}/chat/pictures/00000000-0000-0000-0000-000000000000.png`, { headers: auth })).status, 404);
  assert.throws(() => keptPicture("../x.png"), /not a picture's name/);
});

test("the voice stream sends the picture as it is shown; the turn's memory entry keeps it", async () => {
  const res = await fetch(`${base()}/voice/ask-stream`, {
    method: "POST", headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ text: "Show me the chart", chatId: "test:pictures", quiet: true }),
  });
  const events = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
  const pictures = events.filter((e) => e.type === "picture");
  assert.deepEqual(pictures, [{ type: "picture", url: kept.url, caption: "Chart" }]);
  assert.ok(events.indexOf(pictures[0]) < events.findIndex((e) => e.type === "reply_text"), "while the answer runs");
  assert.equal(events.at(-1).type, "done");
  const { chatId, entry } = remembered.at(-1);
  assert.equal(chatId, "test:pictures");
  assert.deepEqual(entry.pictures, [{ url: kept.url, caption: "Chart" }]);
});
