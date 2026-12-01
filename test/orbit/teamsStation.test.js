// The Teams station's new paths through the orbit's host (assistant/orbitHost.js) and the send route (api/teamsTab.js):
// a reply chip sent from the "For you" inbox goes the composer's way — /teams/send with the reply as its draft, so the
// coaching counts it — and then marks the chat read; the station's read of a chat, its context, the references and the
// inbox are asked only when the page asks. A Kepler of their own, made-up chats; nothing reaches Teams.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createOrbitHosts } from "../../assistant/orbitHost.js";
import createTeamsTabRouter from "../../api/teamsTab.js";
import { getConfig } from "../../core/config.js";
import { readLearningByChat } from "../../core/db.js";

getConfig().embeddings = { provider: "local" }; // the coaching's entry embeds the message: no network here
// A Claude session can start here as on any set-up machine (CI has no key and no login; the host's startSettings would
// find no provider and the session would fail): the API itself is this test's own, no call reaches Anthropic.
process.env.ANTHROPIC_API_KEY ||= "test-key";

// ── the host against a Kepler that records what it is asked ──
const asked = [];
let sendFails = false;
const app = express();
app.use(express.json());
app.use((req, res, next) => { if (req.path.startsWith("/api/teams/")) asked.push([req.method, req.path, req.method === "GET" ? req.query : req.body]); next(); });
app.post("/api/teams/send", (req, res) => (sendFails ? res.status(502).json({ error: "Graph said no" }) : res.json({ ok: true, imageCount: 0 })));
app.post("/api/teams/mark-seen", (req, res) => res.json({ ok: true }));
app.get("/api/teams/all-chats", (req, res) => res.json({ chats: [] }));
app.get("/api/teams/messages", (req, res) => res.json({ mode: "live", messages: [] }));
app.get("/api/teams/insight", (req, res) => res.json({ insight: { key: "m9", topic: "Queue upgrade", replies: [{ id: "r1", text: "On it" }] } }));
app.get("/api/teams/context", (req, res) => res.json({ context: { topic: null, facts: [], code: [], mentioned: { jira: [], prs: [] }, person: null } }));
app.get("/api/teams/refs", (req, res) => res.json({ jira: Object.fromEntries(String(req.query.keys ?? "").split(",").filter(Boolean).map((k) => [k, null])), prs: Object.fromEntries([].concat(req.query.pr ?? []).map((u) => [u, null])) }));
// A session from a chat: the brief as the route answers it (a repository it knows), the start recorded, never a real one.
const started = [];
app.get("/api/teams/session-draft", (req, res) => res.json({ task: `Help me with this chat (${req.query.chatId})`, repo: null, repos: [], pr: null }));
app.post("/api/teams/session-brief", (req, res) => (req.body.repo === "C:/nowhere"
  ? res.status(400).json({ error: "no such repository here: C:/nowhere" })
  : res.json({ cwd: "C:/code/platform-infra", prompt: `${req.body.task}\n\n<teams_chat name="Ops">…</teams_chat>`, title: "Review PR #879" })));
app.post("/api/sessions", (req, res) => { started.push(["start", req.body]); res.json({ key: "k-new", kind: "kepler", provider: req.body.provider, cwd: req.body.cwd, status: "starting" }); });
app.post("/api/sessions/:key/title", (req, res) => { started.push(["title", req.params.key, req.body.title]); res.json({ ok: true }); });
app.get("/api/teams/inbox", (req, res) => res.json({ items: [{ chatId: "19:a@thread.v2", title: "Ops", isGroup: true, from: "Dana", text: "can you?", ts: "2026-11-30T10:00:00Z", tier: 0, low: false, reasons: [], insight: null }], reading: [] }));
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections(); server.close(); });

function orbitHost(t) {
  const got = [];
  const host = createOrbitHosts({ base, active: () => true }).createHost({ page: "orbit", ui: { tell() {}, ask: async () => null }, send: (m) => got.push(m) });
  t.after(() => host.dispose());
  host.visible(true);
  return { host, got };
}
async function until(cond, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  assert.ok(cond(), "not come in time");
}
const DRAFT = { draftReplyId: "r1", draftOriginal: "Not yet, chasing it today", draftIncoming: "Do you have the approval yet?", draftIncomingSender: "Lea" };

test("a reply sent from the inbox: /teams/send with its draft, then the chat read up to its last message, then the page told", async (t) => {
  const { host, got } = orbitHost(t);
  asked.length = 0;
  await host.handle({ type: "orbit:teamsSend", chatId: "19:lea", text: "Not yet, chasing it today", via: "inbox", seenTs: "2026-11-30T12:00:00Z", draft: DRAFT });
  await until(() => got.some((m) => m.type === "orbit:teamsSent"));
  const send = asked.find(([m, p]) => m === "POST" && p === "/api/teams/send");
  assert.deepEqual(send[2], { chatId: "19:lea", text: "Not yet, chasing it today", ...DRAFT });
  const seen = asked.findIndex(([m, p]) => m === "POST" && p === "/api/teams/mark-seen");
  assert.ok(seen > asked.indexOf(send), "read once it went");
  assert.deepEqual(asked[seen][2], { chatId: "19:lea", ts: "2026-11-30T12:00:00Z" });
  assert.deepEqual(got.find((m) => m.type === "orbit:teamsSent"), { type: "orbit:teamsSent", chatId: "19:lea", text: "Not yet, chasing it today", via: "inbox" });
  assert.ok(!asked.some(([, p]) => p === "/api/teams/inbox"), "the inbox is not read while the page does not show it");
});

test("a send that fails: the page hears it with where it came from, and the chat is not marked read", async (t) => {
  const { host, got } = orbitHost(t);
  asked.length = 0;
  sendFails = true;
  try {
    await host.handle({ type: "orbit:teamsSend", chatId: "19:lea", text: "Yes", via: "inbox", seenTs: "2026-11-30T12:00:00Z", draft: DRAFT });
    await until(() => got.some((m) => m.type === "orbit:teamsSendFailed"));
  } finally { sendFails = false; }
  assert.equal(got.find((m) => m.type === "orbit:teamsSendFailed").via, "inbox");
  assert.ok(!asked.some(([, p]) => p === "/api/teams/mark-seen"));
  assert.ok(!got.some((m) => m.type === "orbit:teamsSent"));
});

test("the read of a chat, its context, its references and the inbox: asked only when the page asks", async (t) => {
  const { host, got } = orbitHost(t);
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(!asked.some(([, p]) => ["/api/teams/insight", "/api/teams/context", "/api/teams/refs", "/api/teams/inbox"].includes(p)), "nothing on its own");
  await host.handle({ type: "orbit:teamsInsight", chatId: "19:a@thread.v2" });
  await host.handle({ type: "orbit:teamsContext", chatId: "19:a@thread.v2" });
  await host.handle({ type: "orbit:teamsRefs", keys: ["PROJ-1", 7], prs: ["https://git.example.test/o/r/pull/3"] });
  await host.handle({ type: "orbit:teamsInboxOpen" });
  await until(() => ["orbit:teamsInsight", "orbit:teamsContext", "orbit:teamsRefs", "orbit:teamsInbox"].every((k) => got.some((m) => m.type === k)));
  assert.equal(got.find((m) => m.type === "orbit:teamsInsight").insight.replies[0].text, "On it");
  assert.deepEqual(got.find((m) => m.type === "orbit:teamsRefs"), { type: "orbit:teamsRefs", jira: { "PROJ-1": null }, prs: { "https://git.example.test/o/r/pull/3": null } });
  assert.equal(got.find((m) => m.type === "orbit:teamsInbox").items[0].chatId, "19:a@thread.v2");
  assert.deepEqual(asked.find(([, p]) => p === "/api/teams/refs")[2], { keys: "PROJ-1", pr: "https://git.example.test/o/r/pull/3" }, "a key that is no text is left out");
});

test("a session from a chat: the brief read, the session started as New session starts one with its prompt, named, the page into it", async (t) => {
  const { host, got } = orbitHost(t);
  started.length = 0;
  await host.handle({ type: "orbit:teamsSessionDraft", ask: "a1", chatId: "19:ops", pr: "https://git.example.test/o/r/pull/879", messageId: "m7" });
  await until(() => got.some((m) => m.type === "orbit:teamsSessionDraft"));
  assert.equal(got.find((m) => m.type === "orbit:teamsSessionDraft").draft.task, "Help me with this chat (19:ops)");
  assert.deepEqual(asked.filter(([, p]) => p === "/api/teams/session-draft").at(-1)[2], { chatId: "19:ops", pr: "https://git.example.test/o/r/pull/879", messageId: "m7" });

  await host.handle({ type: "orbit:teamsSession", ask: "a1", chatId: "19:ops", task: "Review PR #879", repo: "C:/code/platform-infra", pr: "https://git.example.test/o/r/pull/879" });
  await until(() => got.some((m) => m.type === "orbit:focus"));
  const brief = asked.filter(([m, p]) => m === "POST" && p === "/api/teams/session-brief").at(-1)[2];
  assert.deepEqual(brief, { chatId: "19:ops", task: "Review PR #879", repo: "C:/code/platform-infra", pr: "https://git.example.test/o/r/pull/879" });
  const [, body] = started.find(([k]) => k === "start");
  assert.equal(body.cwd, "C:/code/platform-infra");
  assert.equal(body.prompt, 'Review PR #879\n\n<teams_chat name="Ops">…</teams_chat>');
  assert.ok(body.provider, "on the owner's last picks (startSettings): its provider at least");
  assert.deepEqual(started.find(([k]) => k === "title"), ["title", "k-new", "Review PR #879"]);
  assert.ok(got.findIndex((m) => m.type === "orbit:teamsSessionStarted" && m.ask === "a1") < got.findIndex((m) => m.type === "orbit:focus"));
  assert.deepEqual(got.find((m) => m.type === "orbit:focus").meta, { key: "k-new", kind: "kepler", provider: body.provider, cwd: "C:/code/platform-infra", status: "starting", title: "Review PR #879" });
});

test("a session that cannot start: its reason to the popover, and nothing started", async (t) => {
  const { host, got } = orbitHost(t);
  started.length = 0;
  await host.handle({ type: "orbit:teamsSession", ask: "a2", chatId: "19:ops", task: "Help", repo: "C:/nowhere" });
  await until(() => got.some((m) => m.type === "orbit:teamsSessionFailed"));
  assert.deepEqual(got.find((m) => m.type === "orbit:teamsSessionFailed"), { type: "orbit:teamsSessionFailed", ask: "a2", error: "no such repository here: C:/nowhere" });
  assert.deepEqual(started, []);
  assert.ok(!got.some((m) => m.type === "orbit:focus"));
});

// ── the send route itself: what the inbox's chip and the composer send arrive the same way ──
const sent = [], audit = [];
const teams = express();
teams.use(express.json());
teams.use("/api", createTeamsTabRouter({ auditLog: (row) => audit.push(row), sendTeamsMessage: async (chatId, text) => { sent.push([chatId, text]); } }));
const teamsServer = await new Promise((resolve) => { const s = teams.listen(0, "127.0.0.1", () => resolve(s)); });
after(() => teamsServer.close());
const postSend = (body) => fetch(`http://127.0.0.1:${teamsServer.address().port}/api/teams/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("/teams/send with a reply chip as its draft: sent, logged as the owner's, coached — as is it was right, edited it is corrected", async () => {
  assert.equal((await postSend({ chatId: "19:coach", text: "Not yet, chasing it today", ...DRAFT })).status, 200);
  assert.equal((await postSend({ chatId: "19:coach", text: "Not yet — Friday", ...DRAFT, draftReplyId: "r2" })).status, 200);
  assert.deepEqual(sent, [["19:coach", "Not yet, chasing it today"], ["19:coach", "Not yet — Friday"]]);
  assert.deepEqual(audit.map((a) => [a.action, a.reply]), [["manual-reply", "Not yet, chasing it today"], ["manual-reply", "Not yet — Friday"]]);
  const learned = readLearningByChat("19:coach").map((e) => [e.outcome, e.keplerReply, e.groundTruth, e.incomingMessage]).sort();
  assert.deepEqual(learned, [
    ["correction", "Not yet, chasing it today", "Not yet — Friday", "Do you have the approval yet?"],
    ["positive", "Not yet, chasing it today", null, "Do you have the approval yet?"],
  ]);
});
