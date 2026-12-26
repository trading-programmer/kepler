// The orbit's channel (api/orbit.js) and its host (assistant/orbitHost.js) against a Kepler of their own: what a client
// hears first, a question to the client answered, a stream that comes back, a channel that went.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import createOrbitRouter from "../../api/orbit.js";
import { ide } from "../../assistant/ide.js";
import { createOrbitHosts } from "../../assistant/orbitHost.js";
import { createChannels } from "../../assistant/orbitChannel.js";

const SESSIONS = [
  { key: "k1", kind: "kepler", provider: "claude", sessionId: "s1", cwd: "C:/Git/web-app", repo: "web-app", title: "Checkout flow", status: "idle" },
  { key: "k2", kind: "kepler", provider: "claude", sessionId: "s2", cwd: "C:/Git/Kepler", repo: "Kepler", title: "Operator", status: "idle" },
];
const app = express();
app.use(express.json());
// The Kepler the host reads: the sessions' stream and list, its state; the rest is not there (the host waits for the
// next tick, as when Kepler is down).
app.get("/api/sessions/orbit/stream", (req, res) => {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(`event: sessions\ndata: ${JSON.stringify({ sessions: SESSIONS, asks: [] })}\n\n`);
});
// The list; the next sessionsFail reads fail (Kepler in a restart's busy minutes).
let sessionsFail = 0;
let onTheWay = []; // sessions being woken
app.get("/api/sessions", (req, res) => (sessionsFail-- > 0 ? res.status(503).json({ error: "busy" }) : res.json({ sessions: SESSIONS, waking: onTheWay })));
// Resume's list, each ask's query kept: the folders a new session's picker offers.
const recentAsks = [];
app.get("/api/sessions/recent", (req, res) => {
  recentAsks.push(req.query);
  res.json({ sessions: [{ sessionId: "s7", provider: "claude", title: "Router", cwd: "C:/Git/billing-service", lastModified: 0 }], errors: {} });
});
// A new session: what each start asked for kept.
const starts = [];
app.post("/api/sessions", (req, res) => { starts.push(req.body); res.json({ key: "k-new", sessionId: null, cwd: req.body.cwd, chrome: !!req.body.chrome }); });
// A chat's stream: each ask's key and cursor kept (what the page has: since, from — and whole, the items it holds cut,
// when it names any); its snapshot at rev 7, a delta when asked for one.
const streamAsks = [];
let voiceStream = null; // k-voice's open stream, for the test to write into
app.get("/api/sessions/:key/stream", (req, res) => {
  streamAsks.push([req.params.key, req.query.since ?? null, req.query.from ?? null, ...(req.query.whole ? [req.query.whole] : [])]);
  streams.set(req.params.key, res);
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  // k-burst: its snapshot, an item and its meta in one chunk — blocks the host reads in one go.
  if (req.params.key === "k-burst") {
    const burst = { key: "k-burst", sessionId: "s-burst", title: "Burst", status: "working" };
    res.write([["snapshot", { meta: burst, items: [], rev: 7 }], ["item", { id: "b1", kind: "text", text: "of the burst", rev: 8 }], ["meta", burst]]
      .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(""));
    return;
  }
  // Keys Kepler has no more: gone, as its route says it (api/sessions.js).
  if (["k-before", "k-gone"].includes(req.params.key)) { res.write(`event: gone
data: {"error":"no session"}

`); return res.end(); }
  if (req.params.key === "k-voice") {
    voiceStream = res;
    res.write(`event: snapshot\ndata: ${JSON.stringify({ meta: { key: "k-voice", status: "idle" }, items: [], rev: 7 })}\n\n`);
    return;
  }
  const meta = SESSIONS.find((s) => s.key === req.params.key);
  res.write(`event: snapshot\ndata: ${JSON.stringify({ meta, items: [], rev: 7, ...(req.query.since != null && { since: Number(req.query.since) }) })}\n\n`);
});
// A session's slash commands (the composer's "/" list); k-cold's ask fails (Kepler restarting).
app.get("/api/sessions/:key/commands", (req, res) => (req.params.key === "k-cold" ? res.status(502).json({ error: "Kepler restarts" })
  : res.json({ commands: [{ name: "compact", description: "Free up context", argumentHint: "<instructions>", aliases: [] }] })));
// A message sent from a chat, as Kepler gets it.
const messagePosts = [];
app.post("/api/sessions/:key/messages", (req, res) => { messagePosts.push([req.params.key, req.body]); res.json({ ok: true }); });
// A session's voice (assistant/sessionHost.js setVoice): its stream says the new meta; what it says of an item.
const voicePosts = [];
app.post("/api/sessions/k-voice/voice", (req, res) => {
  voicePosts.push(req.body);
  voiceStream.write(`event: meta\ndata: ${JSON.stringify({ key: "k-voice", voice: req.body.mode, voiceAt: req.body.client })}\n\n`);
  res.json({ ok: true });
});
app.post("/api/sessions/k-voice/talk", (req, res) => res.end(`${JSON.stringify({ text: `said ${req.body.id} after ${req.body.after}`, audio: "bXAz" })}\n{"text":"More.","audio":"bXA0"}\n`));
// A move to the background (assistant/sessionHost.js background): the call kept; one Claude Code refuses says why.
const bgMoves = [];
app.post("/api/sessions/:key/background", (req, res) => {
  bgMoves.push([req.params.key, req.body.toolUseId]);
  if (req.body.toolUseId === "t-gone") return res.status(409).json({ error: "That call does not run in the foreground as a task (any more)" });
  res.json({ ok: true });
});
// A pin: the bridge's POST; the new list goes out on the session's stream, as Kepler sends it.
const pinPosts = [], streams = new Map();
app.post("/api/sessions/:key/bookmarks", (req, res) => {
  pinPosts.push([req.params.key, req.body]);
  const list = req.body.pinned ? [{ id: req.body.id, kind: "text", text: "The seats", at: null }] : [];
  streams.get(req.params.key)?.write(`event: bookmarks
data: ${JSON.stringify(list)}

`);
  res.json({ bookmarks: list });
});
app.get("/api/state", (req, res) => res.json({ mode: "idle" }));
// Open diff (assistant/ide.js): the item's diff shown, or — no VS Code window — refused with why.
const diffPosts = [];
app.post("/api/sessions/:key/items/:id/diff", (req, res) => {
  diffPosts.push(`${req.params.key}/${req.params.id}`);
  if (req.params.id === "t-none") return res.status(409).json({ error: "No VS Code window is connected to Kepler: the diff opens there." });
  res.json({ ok: true });
});
app.get("/api/knowledge/overview", (req, res) => res.json({ net: { live: 42 } }));
// Teams: the chats as Kepler lists them, a mute that says so on the next read.
const muted = new Set();
app.get("/api/teams/all-chats", (req, res) => res.json({ chats: [{ chatId: "19:g@thread.v2", isGroup: true, title: "Support rota", lastTs: "2026-11-02T08:51:00Z", lastAction: "group-message", ...(muted.has("19:g@thread.v2") && { muted: true }) }] }));
app.post("/api/teams/mute", (req, res) => { if (req.body.muted) muted.add(req.body.chatId); else muted.delete(req.body.chatId); res.json({ ok: true }); });
// The cockpit: one red pipeline until it is muted, then listed among the muted.
const mutedPipes = new Set();
app.get("/api/cockpit", (req, res) => {
  const pipe = { repo: "demo-app", runId: 7, name: ".github/workflows/nightly.yml", branch: "main", url: "https://example.test/runs/7", cause: null };
  const off = mutedPipes.has(`${pipe.repo}|${pipe.name}`);
  res.json({ github: off ? [] : [pipe], githubMuted: off ? [{ repo: pipe.repo, workflow: pipe.name, mutedAt: "2026-12-02T08:00:00Z" }] : [], offer: null });
});
app.post("/api/github/mute", (req, res) => { const k = `${req.body.repo}|${req.body.workflow}`; if (req.body.muted) mutedPipes.add(k); else mutedPipes.delete(k); res.json({ ok: true }); });
// Spotify: connected, a track playing, liked; a button's call, one refused for want of a device.
const spotifyPosts = [];
let spotifySignedIn = true; // false: the owner has not signed in to Spotify yet
app.get("/api/spotify/status", (req, res) => res.json(spotifySignedIn ? { connected: true } : { connected: false, redirectUri: "http://127.0.0.1:8081/api/spotify/callback" }));
app.get("/api/spotify/playback", (req, res) => res.json({ state: { isPlaying: true, trackName: "Harbour Lights", trackUri: "spotify:track:t1", progressMs: 1000, durationMs: 200000 }, devices: [{ id: "d1", name: "PC", isActive: true, volumePercent: 40 }] }));
app.get("/api/spotify/liked", (req, res) => res.json({ uri: req.query.uri, liked: true }));
app.post(/^\/api\/spotify\/(.+)$/, (req, res) => {
  spotifyPosts.push([req.params[0], req.body]);
  if (req.params[0] === "playback/previous") return res.status(409).json({ error: "NO_ACTIVE_DEVICE", message: "Open Spotify on a device first." });
  res.json({ status: "ok", ...(req.params[0] === "playText" ? { played: "Harbour Lights — The Tides" } : req.params[0] === "radio/play" ? { played: "Radio" } : {}) });
});
// The Media station's calls: the owner's library, and the radio's playlist refused while it plays.
app.get("/api/spotify/library", (req, res) => res.json({ meId: "owner", likedTotal: 3, playlists: [{ id: "r1", name: "Radio", kind: "radio" }] }));
app.delete("/api/spotify/playlists/r1", (req, res) => res.status(409).json({ error: "RADIO_ON", message: "Radio plays from it." }));
// The morning edition, as the News widget reads it.
let newsFails = 0; // the next this many reads fail, as one did in a restart's busy minutes
app.get("/api/briefing/edition", (req, res) => (newsFails-- > 0 ? res.status(500).json({ error: "busy" }) : res.json({ edition: { de: { pages: [{ key: "front", headline: "A quiet day" }] } } })));
// Research: started, read twice (writing, then done), the recent ones.
let researchReads = 0;
app.post("/api/research", (req, res) => res.json({ id: "r1", q: req.body.q }));
app.get("/api/research", (req, res) => res.json({ items: [{ id: "r1", q: "billing service", at: "2026-11-01T10:00:00Z" }] }));
app.get("/api/research/:id", (req, res) => res.json({ id: req.params.id, q: "billing service", status: ++researchReads < 2 ? "writing" : "done", text: "## In short", sources: {}, deep: null }));
// Holodeck: a build's start on the events stream (the station's own or a voice turn's), its lines one more per read —
// from where the reader says it is —, the recent ones.
const holoSince = new Map(), holoStreams = new Set();
let holoConnects = 0;
const holoLines = [{ t: "obj", title: "Redis", size: [11, 4, 4] }, { t: "part", id: "loop", name: "Event loop", shape: "torus", r: 0.5, tube: 0.05 }, { t: "info", id: "loop", text: "One thread." }];
const holoStarted = (id, subject) => { for (const s of holoStreams) s.write(`event: started\ndata: ${JSON.stringify({ id, subject })}\n\n`); };
app.get("/api/holodeck/events", (req, res) => {
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
  res.flushHeaders();
  res.write(": open\n\n");
  holoStreams.add(res);
  holoConnects++;
  req.on("close", () => holoStreams.delete(res));
});
const holoBuilds = [], holoDeleted = [];
let holoPicks = { model: "claude-sonnet-5", thinking: "off" };
app.post("/api/holodeck", (req, res) => {
  holoBuilds.push(req.body);
  if (req.body.subject === "Nope") return res.status(400).json({ error: "Opus 5.5 always thinks: Low at the least." });
  holoStarted("h1", req.body.subject);
  res.json({ id: "h1" });
});
app.get("/api/holodeck", (req, res) => res.json({ items: [{ id: "h1", subject: "Redis", title: "Redis", status: "done", parts: 1 }] }));
app.get("/api/holodeck/settings", (req, res) => res.json({ ...holoPicks, models: [] }));
app.put("/api/holodeck/settings", (req, res) => { holoPicks = { model: req.body.model, thinking: req.body.thinking }; res.json({ ...holoPicks, models: [] }); });
app.delete("/api/holodeck/:id", (req, res) => { holoDeleted.push(req.params.id); res.json({ ok: true }); });
const holoChanges = [], holoShown = [];
app.post("/api/holodeck/:id/changes", (req, res) => {
  holoChanges.push({ id: req.params.id, ...req.body });
  if (req.body.change === "Nope") return res.status(409).json({ error: "It is still being built." });
  res.json({ id: req.params.id, title: "Redis", from: 3 });
});
app.post("/api/holodeck/:id/shown", (req, res) => { holoShown.push(req.params.id); res.json({ ok: true }); });
const holoRemoved = [];
app.post("/api/holodeck/:id/remove", (req, res) => {
  holoRemoved.push([req.params.id, req.body.part]);
  if (req.body.part === "busy") return res.status(409).json({ error: "It is still being built." });
  res.json({ id: req.params.id, title: "Redis", from: 3, removed: [req.body.part] });
});
app.get("/api/holodeck/:id", (req, res) => {
  const since = Number(req.query.since) || 0;
  const reads = [...(holoSince.get(req.params.id) ?? []), since];
  holoSince.set(req.params.id, reads);
  const have = Math.min(holoLines.length, reads.length);
  res.json({ id: req.params.id, subject: "Redis", status: have < holoLines.length ? "writing" : "done", from: since, lines: holoLines.slice(since, have), next: have });
});
// Settings: the state, a save (one refused), the connections, the embeddings (one re-embed asked), the background tasks,
// one stopped; a plugin switched and tested, the restart, the pairing code.
let pollSeconds = 30, reembeds = 0;
const settingsPatches = [], bgPosts = [], pluginPatches = [];
const settingsState = () => ({
  groups: [{ id: "general", label: "General", help: "" }, { id: "teams", label: "Teams", help: "" }],
  settings: [{ path: "teams.pollSeconds", group: "teams", section: "Polling", label: "Poll every", help: "", type: "number", unit: "s", min: 10, default: 30, advanced: false, restart: false, value: pollSeconds, isDefault: pollSeconds === 30 }],
  restartPending: [], models: ["claude-opus-5-5"],
});
app.get("/api/settings", (req, res) => res.json(settingsState()));
app.patch("/api/settings", (req, res) => {
  settingsPatches.push(req.body);
  if (req.body.changes["teams.pollSeconds"] < 10) return res.status(400).json({ error: "INVALID", errors: { "teams.pollSeconds": "at least 10" } });
  pollSeconds = req.body.changes["teams.pollSeconds"];
  res.json(settingsState());
});
app.get("/api/settings/connections", (req, res) => res.json([{ id: "spotify", label: "Spotify", ok: false, detail: "not connected", action: { label: "Connect", url: "/api/spotify/connect" } }]));
app.get("/api/embeddings", (req, res) => res.json({ provider: "voyage", model: "voyage-3-lite", current: "voyage:voyage-3-lite", stored: "voyage:voyage-3-lite", mismatch: false, reembed: { state: reembeds ? "done" : "idle" } }));
app.post("/api/embeddings/reembed", (req, res) => { reembeds++; res.status(202).json({ state: "running" }); });
app.patch("/api/plugins/:id", (req, res) => { pluginPatches.push([req.params.id, req.body]); res.json({ plugins: [], restart: true }); });
app.post("/api/plugins/:id/test", (req, res) => res.json(req.params.id === "acme" ? { ok: true, detail: "Connected as Alex" } : { ok: false, detail: "no token" }));
app.get("/api/plugins/:id/readme", (req, res) => (req.params.id === "acme" ? res.json({ markdown: ["# Acme", "", "## What it does", "", "- Tracks things."].join("\n") }) : res.status(404).json({ error: "no README" })));
app.post("/api/orbit/pair", (req, res) => res.json({ url: "http://192.0.2.10:8099", payload: "kepler://pair?url=x&token=y", svg: "<svg></svg>" }));
app.get("/api/bg-health", (req, res) => res.json({ teamsPoll: { enabled: !bgPosts.includes("teamsPoll/stop"), intervalSeconds: 30, consecutiveErrors: 0, lastRunAt: null } }));
app.post("/api/bg/:name/:action", (req, res) => { bgPosts.push(`${req.params.name}/${req.params.action}`); res.json({ status: "stopped", task: req.params.name }); });
// Kepler himself (the orbit's bar): an ask streamed as /api/ask-deep streams it (each body kept; "wait" holds its answer
// for the test's word, "cut" ends without one, "refuse" is turned away), the owner's thread as the dashboard keeps it, the owner's own
// messages since a time (newest first, as Kepler lists them), a reply's speech, the dictation.
const askBodies = [];
let askRelease = null;
app.post("/api/ask-deep", (req, res) => {
  askBodies.push(req.body);
  if (req.body.sentence === "refuse") return res.status(403).json({ error: "deep mode is dashboard-only" });
  res.writeHead(200, { "Content-Type": "application/x-ndjson" });
  const line = (o) => res.write(JSON.stringify(o) + "\n");
  line({ type: "tool", name: "mcp__tracker__search", detail: "project = PROJ" });
  for (const text of ["Three ", "tickets ", "open."]) line({ type: "delta", text });
  if (req.body.sentence === "cut") return res.end();
  const end = () => { line({ type: "answer", answer: "Three tickets open.", toolsUsed: ["jira_search"], deep: false }); res.end(); };
  if (req.body.sentence === "wait") askRelease = end; else setTimeout(end, 150);
});
app.get("/api/chat/history", (req, res) => res.json(req.query.chatId !== "dashboard:owner" ? [] : [
  { ts: "2026-11-26T08:00:00.000Z", question: "What is next?", reply: "Three meetings.", sender: "Alex" },
  { ts: "2026-11-26T09:00:00.000Z", proactive: true, message: "The staging alert cleared", severity: "info", route: "chat" },
  { ts: "2026-11-26T10:00:00.000Z", question: "Just asked", reply: "" },
]));
const proactiveNow = [];
app.get("/api/chat/proactive-since", (req, res) => res.json(proactiveNow.filter((m) => m.ts > req.query.since).sort((a, b) => b.ts.localeCompare(a.ts))));
app.post("/api/speak", (req, res) => (req.body.text === "fail" ? res.status(502).json({ error: "TTS down" }) : res.json({ audio: Buffer.from(`mp3:${req.body.text}`).toString("base64") })));
const dictationCalls = [];
app.post("/api/dictation", (req, res) => { dictationCalls.push("start"); res.json({ ok: true }); });
app.get("/api/dictation/stream", (req, res) => { res.writeHead(200, { "Content-Type": "text/event-stream" }); res.write(`event: text\ndata: ${JSON.stringify({ text: "Hello Kep" })}\n\n`); });
app.post("/api/dictation/stop", (req, res) => { dictationCalls.push("stop"); res.json({ text: "Hello Kepler" }); });
app.delete("/api/dictation", (req, res) => { dictationCalls.push("cancel"); res.json({ ok: true }); });
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
// The Earth's image as assistant/earth.js would keep it (none until a test sets one), each read counted.
let earthNow = null, earthReads = 0, mapNow = null, mapReads = 0;
// The screensaver as the test has it: its starts, and how it stands (the test sets the greeting).
const saver = { starts: [], now: { running: false, startedAt: null, endedAt: null, greeting: null } };
saver.start = (p) => { saver.starts.push(p); saver.now = { running: true, startedAt: "2026-11-17T15:00:00.000Z", endedAt: null, greeting: null }; return saver.now; };
saver.state = () => saver.now;
saver.ended = async () => ({ text: "", audio: null });
let systemNow = null, systemReads = 0;
// His VPN (assistant/vpn.js): its state as the test sets it, the logins asked for.
const vpnFake = { now: { available: true, connected: false, since: null, endsAt: null, busy: null, lastError: null }, logins: 0 };
vpnFake.state = () => vpnFake.now;
vpnFake.connect = async () => { vpnFake.logins++; return vpnFake.now; };
// Every plugin runs here, but those a test switches off.
const off = new Set();
const active = (id) => !off.has(id);
app.use("/api", createOrbitRouter({ base, retryMs: 50, active, earth: () => { earthReads++; return earthNow; }, earthMap: () => { mapReads++; return mapNow; }, nightMap: () => "data:image/jpeg;base64,NIGHT", screensaver: saver, system: () => { systemReads++; return systemNow; }, vpn: () => vpnFake }));
after(() => { server.closeAllConnections(); server.close(); });

let n = 0;
// A client: its stream's events as they come, a wait for one, its posts.
async function client(page, id = `test-client-${++n}-${Date.now()}`) {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/api/orbit/channel?client=${id}&page=${page}`, { signal: ctrl.signal });
  assert.equal(res.status, 200);
  const got = [], waiters = [];
  (async () => {
    const decoder = new TextDecoder();
    let buf = "";
    try {
      for await (const chunk of res.body) {
        buf += decoder.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const event = /^event: (.+)$/m.exec(block)?.[1], data = /^data: (.+)$/m.exec(block)?.[1];
          if (!event) continue;
          got.push({ event, ...JSON.parse(data) });
          for (const w of waiters.splice(0)) w();
        }
      }
    } catch { /* closed */ }
  })();
  const next = async (pred, ms = 3000) => {
    const end = Date.now() + ms;
    for (;;) {
      const hit = got.find(pred);
      if (hit) return hit;
      if (Date.now() > end) throw new Error("not heard: " + JSON.stringify(got.map((g) => g.type ?? g.event)));
      await new Promise((r) => { waiters.push(r); setTimeout(r, 50); });
    }
  };
  const post = (...messages) => fetch(`${base}/api/orbit/channel/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages }) });
  return { id, got, next, post, close: () => ctrl.abort() };
}

test("a new client hears hello, then — shown, its page ready — the orbit's sessions", async () => {
  const c = await client("orbit");
  assert.deepEqual(await c.next((g) => g.event === "hello"), { event: "hello", fresh: true });
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  const s = await c.next((g) => g.type === "orbit:sessions");
  assert.deepEqual(s.data.sessions.map((x) => x.key), ["k1", "k2"]);
  assert.ok(c.got.some((g) => g.type === "orbit:visible" && g.visible === true));
  await c.post({ type: "host:bye" });
  c.close();
});

test("a page loaded while hidden gets its Teams groups at once: they are its state, not a stream", async () => {
  const c = await client("orbit");
  await c.next((g) => g.event === "hello");
  await c.post({ type: "orbit:ready" }); // the app loads a new page behind another tab: no host:visible yet
  assert.ok(Array.isArray((await c.next((g) => g.type === "orbit:teamsGroups")).groups));
  await c.post({ type: "host:bye" });
  c.close();
});

test("a page gets the desk's layout before its sessions: its windows stand before its chats open in them", async () => {
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  await c.next((g) => g.type === "orbit:sessions");
  const types = c.got.map((g) => g.type);
  assert.ok(types.includes("orbit:desk"));
  assert.ok(types.indexOf("orbit:desk") < types.indexOf("orbit:sessions"));
  await c.post({ type: "host:bye" });
  c.close();
});

test("the Knowledge station is read only once it opens", async () => {
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  await c.next((g) => g.type === "orbit:sessions");
  assert.ok(!c.got.some((g) => g.type === "orbit:knowledge"));
  await c.post({ type: "orbit:knowledgeOpen" });
  assert.equal((await c.next((g) => g.type === "orbit:knowledge")).data.net.live, 42);
  await c.post({ type: "orbit:knowledgeClose" }, { type: "host:bye" });
  c.close();
});

test("a chat muted from the page is muted in Kepler, and the chats read again say so", async () => {
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  await c.next((g) => g.type === "orbit:teams");
  await c.post({ type: "orbit:teamsMute", chatId: "19:g@thread.v2", muted: true });
  assert.equal((await c.next((g) => g.type === "orbit:teams" && g.chats[0]?.muted)).chats[0].chatId, "19:g@thread.v2");
  assert.ok(muted.has("19:g@thread.v2"));
  const before = c.got.length;
  await c.post({ type: "orbit:teamsMute", chatId: "19:g@thread.v2", muted: false });
  await c.next((g) => c.got.indexOf(g) >= before && g.type === "orbit:teams" && !g.chats[0]?.muted);
  assert.ok(!muted.has("19:g@thread.v2"));
  await c.post({ type: "host:bye" });
  c.close();
});

test("a pipeline muted from its red card is muted in Kepler, and the cockpit read again leaves it out", async () => {
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  assert.equal((await c.next((g) => g.type === "orbit:cockpit")).data.github.length, 1);
  await c.post({ type: "orbit:pipelineMute", repo: "demo-app", workflow: ".github/workflows/nightly.yml", muted: true });
  const after = await c.next((g) => g.type === "orbit:cockpit" && !g.data.github.length);
  assert.deepEqual(after.data.githubMuted.map((p) => [p.repo, p.workflow]), [["demo-app", ".github/workflows/nightly.yml"]]);
  const before = c.got.length;
  await c.post({ type: "orbit:pipelineMute", repo: "demo-app", workflow: ".github/workflows/nightly.yml", muted: false });
  await c.next((g) => c.got.indexOf(g) >= before && g.type === "orbit:cockpit" && g.data.github.length === 1);
  assert.equal(mutedPipes.size, 0);
  await c.post({ type: "host:bye" });
  c.close();
});

test("not signed in to Spotify: the widget hears so with the redirect URI, and after Connect the player comes by itself", async () => {
  spotifySignedIn = false;
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" }, { type: "orbit:spotifyRead" });
  assert.deepEqual((await c.next((g) => g.type === "orbit:spotify")).data, { connected: false, redirectUri: "http://127.0.0.1:8081/api/spotify/callback", keys: true });
  await c.post({ type: "orbit:mediaConnect" });
  assert.equal((await c.next((g) => g.type === "host:open")).url, "/api/spotify/connect");
  spotifySignedIn = true; // the owner agreed in the browser
  assert.equal((await c.next((g) => g.type === "orbit:spotify" && g.data?.state, 15000)).data.state.trackName, "Harbour Lights");
  await c.post({ type: "host:bye" });
  c.close();
});

test("the Music widget hears the player with its like; a button is the call it names, and its outcome is said", async () => {
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" }, { type: "orbit:spotifyRead" });
  const p = await c.next((g) => g.type === "orbit:spotify" && g.data);
  assert.deepEqual([p.data.state.trackName, p.data.liked, p.data.devices[0].name], ["Harbour Lights", true, "PC"]);
  await c.post({ type: "orbit:spotifyCtl", action: "text", q: "harbour lights" });
  assert.equal((await c.next((g) => g.type === "orbit:spotifyNote" && !g.bad)).text, "Playing Harbour Lights — The Tides");
  await c.post({ type: "orbit:spotifyCtl", action: "previous" });
  assert.equal((await c.next((g) => g.type === "orbit:spotifyNote" && g.bad)).text, "No player is active: pick a device, or open Spotify on one.");
  await c.post({ type: "orbit:spotifyCtl", action: "volume", percent: 55 });
  await c.next(() => spotifyPosts.some(([path, body]) => path === "volume" && body.percent === 55));
  assert.deepEqual(spotifyPosts.map(([path]) => path), ["playText", "playback/previous", "volume"]);
  // Radio: said as it starts and once it plays; a rating and the genres are the calls they name.
  await c.post({ type: "orbit:spotifyCtl", action: "radio" });
  await c.next((g) => g.type === "orbit:spotifyNote" && g.text === "The radio is starting…");
  await c.next((g) => g.type === "orbit:spotifyNote" && g.text === "Playing Radio");
  await c.post({ type: "orbit:spotifyCtl", action: "rate", uri: "spotify:track:t1", rating: 7 }, { type: "orbit:spotifyCtl", action: "genres", genres: ["Country", "Sea shanties"], custom: ["Sea shanties"] });
  await c.next(() => spotifyPosts.length === 6);
  const said = Object.fromEntries(spotifyPosts.slice(3));
  assert.deepEqual(said, { "radio/play": {}, rate: { uri: "spotify:track:t1", rating: 7 }, "radio/genres": { genres: ["Country", "Sea shanties"], custom: ["Sea shanties"] } });
  await c.post({ type: "host:bye" });
  c.close();
});

test("the Earth goes to a page once: with its load, not again while it is the one the page has, a new one when it comes", async () => {
  earthNow = { ts: 20261116073000, at: "2026-11-16T07:30:00Z", image: "data:image/png;base64,AAAA" };
  const c = await client("orbit");
  const earths = () => c.got.filter((g) => g.type === "orbit:earth");
  // Shown and ready in one batch: two reads, one image.
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  assert.deepEqual((await c.next((g) => g.type === "orbit:earth")).data, { at: "2026-11-16T07:30:00Z", image: "data:image/png;base64,AAAA" });
  const settled = async (reads) => { await c.next(() => earthReads >= reads); await new Promise((r) => setTimeout(r, 150)); };
  await settled(2);
  assert.equal(earths().length, 1);
  // Shown again: read again, the same image — not sent.
  const reads = earthReads;
  await c.post({ type: "host:visible", visible: false }, { type: "host:visible", visible: true });
  await settled(reads + 1);
  assert.equal(earths().length, 1);
  // A new one: sent; the page loaded again (it has none): sent again.
  earthNow = { ts: 20261116074500, at: "2026-11-16T07:45:00Z", image: "data:image/png;base64,BBBB" };
  await c.post({ type: "host:visible", visible: false }, { type: "host:visible", visible: true });
  await c.next((g) => g.type === "orbit:earth" && g.data.at === "2026-11-16T07:45:00Z");
  await c.post({ type: "orbit:ready" });
  await c.next(() => earths().length === 3);
  assert.deepEqual(earths().map((g) => g.data.at), ["2026-11-16T07:30:00Z", "2026-11-16T07:45:00Z", "2026-11-16T07:45:00Z"]);
  // The route itself: the image only for an asker that has another (or none).
  const ask = async (have) => (await (await fetch(`${base}/api/orbit/earth${have ? `?have=${have}` : ""}`)).json()).earth;
  assert.equal(await ask("2026-11-16T07:45:00Z"), null);
  assert.equal((await ask("2026-11-16T07:30:00Z")).at, "2026-11-16T07:45:00Z");
  assert.equal((await ask()).image, "data:image/png;base64,BBBB");
  earthNow = null;
  await c.post({ type: "host:bye" });
  c.close();
});

test("the whole Earth's map goes only to a page that asks for it (the PC's), once, and again when a new one comes", async () => {
  mapNow = { at: "2026-11-17T16:30:21Z", from: "2026-11-17T16:00:00Z", image: "data:image/png;base64,MAP1" };
  const c = await client("orbit");
  const maps = () => c.got.filter((g) => g.type === "orbit:earthMap");
  const nights = () => c.got.filter((g) => g.type === "orbit:nightMap");
  // A page that does not ask (the phone's, the tablet's): its Earth, never the map.
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  await c.next((g) => g.type === "orbit:earth" || earthReads > 0);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(maps().length, 0);
  assert.equal(mapReads, 0, "not even read");
  assert.equal(nights().length, 0, "nor the Earth at night");
  // The PC's page asks: the map, once.
  await c.post({ type: "orbit:earthMapWanted" });
  assert.deepEqual((await c.next((g) => g.type === "orbit:earthMap")).data, { at: "2026-11-17T16:30:21Z", from: "2026-11-17T16:00:00Z", image: "data:image/png;base64,MAP1" });
  await c.post({ type: "host:visible", visible: false }, { type: "host:visible", visible: true });
  await c.next(() => mapReads >= 2);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(maps().length, 1, "the same map: not again");
  // A new one comes: sent. The page loads again: it asks again, and gets it again.
  mapNow = { ...mapNow, at: "2026-11-17T17:00:21Z", image: "data:image/png;base64,MAP2" };
  await c.post({ type: "host:visible", visible: false }, { type: "host:visible", visible: true });
  await c.next((g) => g.type === "orbit:earthMap" && g.data.at === "2026-11-17T17:00:21Z");
  // The Earth at night came with the first map, once a page — again for a page loaded anew.
  assert.equal(nights().length, 1);
  assert.deepEqual(nights()[0].data, { image: "data:image/jpeg;base64,NIGHT" });
  await c.post({ type: "orbit:ready" }, { type: "orbit:earthMapWanted" });
  await c.next(() => maps().length === 3);
  await c.next(() => nights().length === 2);
  // The route itself: the map only for an asker that has another (or none).
  const ask = async (have) => (await (await fetch(`${base}/api/orbit/earth-map${have ? `?have=${have}` : ""}`)).json()).map;
  assert.equal(await ask("2026-11-17T17:00:21Z"), null);
  assert.equal((await ask()).image, "data:image/png;base64,MAP2");
  mapNow = null;
  await c.post({ type: "host:bye" });
  c.close();
});

test("the screensaver starts at the orbit's point, and the page that started it gets Kepler's greeting when it ends", async () => {
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" }, { type: "orbit:screensaver", x: 3000, y: 700 });
  await c.next(() => saver.starts.length === 1);
  assert.deepEqual(saver.starts[0], { x: 3000, y: 700 });
  // It ends: the greeting comes with the host's next ask (every 3 s).
  saver.now = { running: false, startedAt: "2026-11-17T15:00:00.000Z", endedAt: "2026-11-17T15:47:00.000Z", greeting: { text: "Welcome back, Alex.", at: "2026-11-17T15:47:01.000Z" } };
  assert.equal((await c.next((g) => g.type === "orbit:greeting", 6000)).text, "Welcome back, Alex.");
  await c.post({ type: "host:bye" });
  c.close();
});

test("the system's load goes only to a page that asks for it (the PC's); not asked, it is not even read", async () => {
  systemNow = { at: "2026-11-18T09:00:00.000Z", cores: 20, cpu: { total: 18, kepler: 3.6 }, ram: { total: 16e9, used: 15e9, kepler: 2e9 }, kepler: { server: { cpu: 0.4, ram: 0.2e9 }, sessions: { count: 5, cpu: 3.2, ram: 1.8e9 } }, top: [], history: [] };
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(systemReads, 0, "a page that did not ask");
  await c.post({ type: "orbit:systemWanted" });
  assert.deepEqual((await c.next((g) => g.type === "orbit:system")).data, systemNow);
  assert.deepEqual((await (await fetch(`${base}/api/orbit/system`)).json()).system, systemNow, "the route itself");
  systemNow = null;
  await c.post({ type: "host:bye" });
  c.close();
});

test("the VPN's state goes to the orbit as it shows; its button starts a login, and a second while one runs is refused", async () => {
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  assert.equal((await c.next((g) => g.type === "orbit:vpn")).data.connected, false);
  await c.post({ type: "orbit:vpnLogin" });
  await c.next((g) => g.type === "orbit:vpn" && g.data.busy === null && vpnFake.logins === 1);
  vpnFake.now = { ...vpnFake.now, busy: { auto: false, attempt: 1, tries: 1, step: "clicked" } };
  assert.equal((await fetch(`${base}/api/orbit/vpn/login`, { method: "POST" })).status, 409);
  assert.equal(vpnFake.logins, 1);
  vpnFake.now = { ...vpnFake.now, busy: null, available: false };
  assert.equal((await fetch(`${base}/api/orbit/vpn/login`, { method: "POST" })).status, 404);
  vpnFake.now = { ...vpnFake.now, available: true };
  await c.post({ type: "host:bye" });
  c.close();
});

test("an edition that failed on the page's load is asked again soon, not at the next ten-minute round", async () => {
  newsFails = 2; // the load's two reads (visible, the page's ask) both fall into the busy minutes
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" }, { type: "orbit:newsRead" });
  assert.equal((await c.next((g) => g.type === "orbit:news")).data.edition.de.pages[0].headline, "A quiet day");
  assert.equal(newsFails, -1, "the two failed reads, then one retry");
  await c.post({ type: "host:bye" });
  c.close();
});

test("a research is followed until its write-up is done, then the recent ones come", async () => {
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  await c.next((g) => g.type === "orbit:sessions");
  await c.post({ type: "orbit:researchStart", q: "billing service" });
  const done = await c.next((g) => g.type === "orbit:research" && g.data.status === "done");
  assert.equal(done.data.id, "r1");
  assert.ok(c.got.some((g) => g.type === "orbit:research" && g.data.status === "writing"), "its write-up as it went");
  assert.equal((await c.next((g) => g.type === "orbit:researchList")).items[0].q, "billing service");
  await c.post({ type: "host:bye" });
  c.close();
});

test("a hologram built from the station: its start opens it, its lines come as they stream, each once, then the recent ones", async () => {
  const c = await client("orbit");
  const connects = holoConnects;
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  await until(() => holoConnects > connects); // the host hears of builds while the orbit shows
  await c.post({ type: "orbit:holoBuild", subject: "Redis", lens: "system" });
  assert.equal((await c.next((g) => g.type === "orbit:holoShow")).id, "h1");
  await c.next((g) => g.type === "orbit:holo" && g.data.status === "done");
  const lines = c.got.filter((g) => g.type === "orbit:holo").flatMap((g) => g.data.lines.map((l) => l.t));
  assert.deepEqual(lines, ["obj", "part", "info"], "every line once, in order");
  assert.deepEqual(holoSince.get("h1"), [0, 1, 2], "each read from where the last one ended");
  assert.equal((await c.next((g) => g.type === "orbit:holoList" && c.got.indexOf(g) > c.got.findIndex((x) => x.type === "orbit:holoShow"))).items[0].id, "h1");
  await c.post({ type: "host:bye" });
  c.close();
});

test("a hologram started elsewhere (a voice turn) opens the station of a shown orbit and is followed; opened again, all its lines", async () => {
  const c = await client("orbit");
  const connects = holoConnects;
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  await until(() => holoConnects > connects);
  holoStarted("h2", "Case Service");
  assert.equal((await c.next((g) => g.type === "orbit:holoShow" && g.id === "h2")).subject, "Case Service");
  await c.next((g) => g.type === "orbit:holo" && g.data.id === "h2" && g.data.status === "done");
  const mark = c.got.length;
  await c.post({ type: "orbit:holoOpen", id: "h2" });
  const again = await c.next((g) => c.got.indexOf(g) >= mark && g.type === "orbit:holo" && g.data.id === "h2");
  assert.equal(again.data.from, 0, "from its first line");
  await c.post({ type: "host:bye" });
  c.close();
});

test("the Holodeck's pickers: shown with the recent ones, saved through the host, carried by a build; a refused build and a deletion", async () => {
  const c = await client("orbit");
  await c.post({ type: "orbit:holoList" });
  assert.deepEqual((await c.next((g) => g.type === "orbit:holoSettings")).settings, { model: "claude-sonnet-5", thinking: "off", models: [] });
  let mark = c.got.length;
  await c.post({ type: "orbit:holoSettings", model: "claude-opus-5-5", thinking: "low" });
  const saved = await c.next((g) => c.got.indexOf(g) >= mark && g.type === "orbit:holoSettings");
  assert.deepEqual([saved.settings.model, saved.settings.thinking], ["claude-opus-5-5", "low"]);
  await c.post({ type: "orbit:holoBuild", subject: "Nope", lens: "auto", model: "claude-opus-5-5", thinking: "off" });
  const failed = await c.next((g) => g.type === "orbit:holoFailed");
  assert.deepEqual([failed.subject, failed.error], ["Nope", "Opus 5.5 always thinks: Low at the least."]);
  assert.deepEqual(holoBuilds.at(-1), { subject: "Nope", lens: "auto", model: "claude-opus-5-5", thinking: "off" });
  await c.post({ type: "orbit:holoOpen", id: "h1" });
  await until(() => holoShown.includes("h1"));
  const reads = holoSince.get("h1")?.length ?? 0;
  await c.post({ type: "orbit:holoChange", id: "h1", change: "an oxygen atom", model: "claude-sonnet-5", thinking: "off" });
  await until(() => holoChanges.length > 0);
  assert.deepEqual(holoChanges.at(-1), { id: "h1", change: "an oxygen atom", model: "claude-sonnet-5", thinking: "off" });
  await until(() => (holoSince.get("h1")?.length ?? 0) > reads, 3000); // followed on: by the follow under way, or one from its line 3
  await c.post({ type: "orbit:holoChange", id: "h1", change: "Nope" });
  const notTaken = await c.next((g) => g.type === "orbit:holoChangeFailed");
  assert.deepEqual([notTaken.id, notTaken.change, notTaken.error], ["h1", "Nope", "It is still being built."]);
  await c.post({ type: "orbit:holoRemove", id: "h1", part: "loop" });
  await until(() => holoRemoved.length > 0);
  assert.deepEqual(holoRemoved.at(-1), ["h1", "loop"]);
  await c.post({ type: "orbit:holoRemove", id: "h1", part: "busy" });
  const removeRefused = await c.next((g) => g.type === "orbit:holoRemoveFailed");
  assert.deepEqual([removeRefused.id, removeRefused.error], ["h1", "It is still being built."]);
  mark = c.got.length;
  await c.post({ type: "orbit:holoDelete", id: "h1" });
  await c.next((g) => c.got.indexOf(g) >= mark && g.type === "orbit:holoList");
  assert.deepEqual(holoDeleted, ["h1"]);
  await c.post({ type: "host:bye" });
  c.close();
});

// The Settings station's host: a client shown and ready, its station opened (all four parts heard).
async function settingsClient() {
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  await c.next((g) => g.type === "orbit:sessions");
  await c.post({ type: "orbit:settingsOpen" });
  await Promise.all(["orbit:settings", "orbit:settingsConnections", "orbit:embeddings", "orbit:bgHealth", "orbit:plugins"].map((t) => c.next((g) => g.type === t)));
  return c;
}
// What came after a mark (c.got.length before a post).
const since = (c, mark, type) => (g) => c.got.indexOf(g) >= mark && g.type === type;

test("Settings are read only once the station opens: the settings, the connections, the embeddings, the background tasks", async () => {
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  await c.next((g) => g.type === "orbit:sessions");
  assert.ok(!c.got.some((g) => /^orbit:(settings|embeddings|bgHealth)/.test(g.type)), "nothing before it opens");
  await c.post({ type: "orbit:settingsOpen" });
  assert.deepEqual((await c.next((g) => g.type === "orbit:settings")).data.groups.map((g) => g.id), ["general", "teams"]);
  assert.equal((await c.next((g) => g.type === "orbit:settingsConnections")).data[0].action.url, "/api/spotify/connect", "relative: the client resolves it against the server's address");
  assert.equal((await c.next((g) => g.type === "orbit:embeddings")).data.mismatch, false);
  assert.equal((await c.next((g) => g.type === "orbit:bgHealth")).data.teamsPoll.intervalSeconds, 30);
  await c.post({ type: "orbit:settingsClose" }, { type: "host:bye" });
  c.close();
});

test("a setting saved is a PATCH of { changes }, answered with the whole state and the paths saved; one refused says why", async () => {
  const c = await settingsClient();
  let mark = c.got.length;
  await c.post({ type: "orbit:settingsSave", changes: { "teams.pollSeconds": 45 } });
  const ok = await c.next(since(c, mark, "orbit:settings"));
  assert.deepEqual(settingsPatches.at(-1), { changes: { "teams.pollSeconds": 45 } });
  assert.deepEqual(ok.saved, ["teams.pollSeconds"]);
  assert.equal(ok.data.settings[0].value, 45);
  await c.next(since(c, mark, "orbit:bgHealth")); // a switch may have started or stopped a task
  mark = c.got.length;
  await c.post({ type: "orbit:settingsSave", changes: { "teams.pollSeconds": 2 } });
  const bad = await c.next(since(c, mark, "orbit:settingsError"));
  assert.deepEqual(bad, { event: "m", type: "orbit:settingsError", paths: ["teams.pollSeconds"], errors: { "teams.pollSeconds": "at least 10" } });
  assert.equal(pollSeconds, 45, "nothing saved");
  await c.post({ type: "orbit:settingsClose" }, { type: "host:bye" });
  c.close();
});

test("the Marketplace hears the plugins as it opens and a plugin's README for its page; one without says so", async () => {
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  let mark = c.got.length;
  await c.post({ type: "orbit:marketOpen" });
  assert.ok(Array.isArray((await c.next(since(c, mark, "orbit:plugins"))).plugins));
  await c.post({ type: "orbit:pluginReadme", id: "acme" }, { type: "orbit:pluginReadme", id: "nope" });
  assert.match((await c.next((g) => g.type === "orbit:pluginReadme" && g.id === "acme")).markdown, /## What it does/);
  assert.ok((await c.next((g) => g.type === "orbit:pluginReadme" && g.id === "nope")).error);
  await c.post({ type: "orbit:marketClose" }, { type: "host:bye" });
  c.close();
});

test("a plugin switched, tested; a re-embed; the pairing code — each the call it names, its outcome back to the page", async () => {
  const c = await settingsClient();
  let mark = c.got.length;
  await c.post({ type: "orbit:pluginPatch", id: "acme", enabled: true, secrets: { ACME_TOKEN: "fake-token" } });
  const done = await c.next(since(c, mark, "orbit:pluginResult"));
  assert.deepEqual([done.id, done.action, done.ok, done.restart], ["acme", "patch", true, true]);
  assert.deepEqual(pluginPatches.at(-1), ["acme", { enabled: true, secrets: { ACME_TOKEN: "fake-token" } }]);
  await c.next(since(c, mark, "orbit:plugins"));
  mark = c.got.length;
  await c.post({ type: "orbit:pluginTest", id: "acme" });
  const t = await c.next(since(c, mark, "orbit:pluginResult"));
  assert.deepEqual([t.action, t.ok, t.detail], ["test", true, "Connected as Alex"]);
  mark = c.got.length;
  await c.post({ type: "orbit:reembed" });
  assert.equal((await c.next(since(c, mark, "orbit:embeddings"))).data.reembed.state, "done");
  assert.equal(reembeds, 1);
  await c.post({ type: "orbit:pair" });
  assert.equal((await c.next((g) => g.type === "orbit:pair")).url, "http://192.0.2.10:8099");
  await c.post({ type: "orbit:settingsClose" }, { type: "host:bye" });
  c.close();
});

test("a background task stopped is the POST its name and action make, and the tasks read after it", async () => {
  const c = await settingsClient();
  const mark = c.got.length;
  await c.post({ type: "orbit:bgTask", name: "teamsPoll", action: "stop" });
  const after = await c.next(since(c, mark, "orbit:bgHealth"));
  assert.deepEqual(bgPosts, ["teamsPoll/stop"]);
  assert.equal(after.data.teamsPoll.enabled, false);
  await c.post({ type: "orbit:settingsClose" }, { type: "host:bye" });
  c.close();
});

test("a question to the client (host:pickRepo) waits for its answer, and the page hears the outcome", async () => {
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  await c.next((g) => g.type === "orbit:sessions");
  await c.post({ type: "orbit:label", id: "s1", repo: "web-app", own: true });
  const ask = await c.next((g) => g.type === "host:pickRepo");
  assert.ok(ask.rid > 0);
  assert.equal(ask.auto, true);
  assert.deepEqual(ask.repos, ["Kepler", "web-app"]); // the repos the orbit knows
  assert.ok(!c.got.some((g) => g.type === "orbit:labeled"), "nothing before the answer");
  await c.post({ type: "host:reply", rid: ask.rid, value: "Kepler" });
  assert.deepEqual(await c.next((g) => g.type === "orbit:labeled"), { event: "m", type: "orbit:labeled", id: "s1", repo: "Kepler" });
  await c.post({ type: "host:bye" });
  c.close();
});

test("a new session's folder picker offers the folders of Claude Code's recent sessions, without Copilot's look", async () => {
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  await c.next((g) => g.type === "orbit:sessions");
  await c.post({ type: "orbit:new" });
  const ask = await c.next((g) => g.type === "host:pickFolder");
  assert.deepEqual(ask.folders, ["C:/Git/billing-service"]); // no repository under this test's workspace
  assert.deepEqual(recentAsks, [{ providers: "claude" }]); // Copilot's look spawns its process and takes seconds
  await c.post({ type: "host:reply", rid: ask.rid, value: null }, { type: "host:bye" });
  c.close();
});

test("a stream that drops comes back to the same host; a channel that went answers 410", async () => {
  const first = await client("orbit");
  await first.next((g) => g.event === "hello");
  first.close();
  await new Promise((r) => setTimeout(r, 100));
  const again = await client("orbit", first.id);
  assert.deepEqual(await again.next((g) => g.event === "hello"), { event: "hello", fresh: false });
  // the same id for another page: refused
  const res = await fetch(`${base}/api/orbit/channel?client=${first.id}&page=session`);
  assert.equal(res.status, 409);
  await again.post({ type: "host:bye" });
  assert.equal((await again.post({ type: "orbit:ready" })).status, 410);
  again.close();
});

test("a chat's stream asks only for what its page has not: the cache its focus names, then what went to it; the whole on history", async () => {
  const c = await client("orbit");
  const asked = async (n) => {
    const end = Date.now() + 3000;
    while (streamAsks.length < n && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
    return streamAsks.slice(-1)[0];
  };
  const at = streamAsks.length;
  const k1 = SESSIONS[0];
  // The pane painted k1 from the page's cache: items up to rev 5, from the item i3 on.
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" }, { type: "ready", pane: 0 }, { type: "orbit:focus", meta: k1, pane: 0, have: { key: "k1", rev: 5, from: "i3" } });
  assert.deepEqual(await asked(at + 1), ["k1", "5", "i3"]);
  assert.equal((await c.next((g) => g.type === "snapshot")).data.since, 5);
  // Hidden, shown again: from what went to it (the snapshot's rev 7), its items still from i3 on.
  await c.post({ type: "host:visible", visible: false });
  await c.post({ type: "host:visible", visible: true });
  assert.deepEqual(await asked(at + 2), ["k1", "7", "i3"]);
  // Its "Earlier messages": the whole session; after that a rest asks from its first item on.
  await c.post({ type: "history", pane: 0 });
  assert.deepEqual(await asked(at + 3), ["k1", null, null]);
  await c.post({ type: "host:visible", visible: false });
  await c.post({ type: "host:visible", visible: true });
  assert.deepEqual(await asked(at + 4), ["k1", "7", null]);
  // A cache of another session's: the whole of this one.
  await c.post({ type: "orbit:focus", meta: SESSIONS[1], pane: 0, have: { key: "k1", rev: 7, from: null } });
  assert.deepEqual(await asked(at + 5), ["k2", null, null]);
  // The page loaded again (its client kept): the pane follows nothing until a focus — no whole snapshot of before.
  await c.post({ type: "ready", pane: 0 });
  await c.post({ type: "host:visible", visible: false });
  await c.post({ type: "host:visible", visible: true });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(streamAsks.length, at + 5);
  await c.post({ type: "host:bye" });
  c.close();
});

test("a page's first batch brings back its chat: bound by its key at once, by its session id under a new key once looked up, back to the list when gone", async () => {
  const asked = async (n) => {
    const end = Date.now() + 3000;
    while (streamAsks.length < n && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
    return streamAsks.slice(-1)[0];
  };
  // Its key: one batch — visible, ready, the panes' ready, the focus — and the chat is the delta after what it kept.
  const a = await client("orbit");
  let at = streamAsks.length;
  await a.post({ type: "host:visible", visible: true }, { type: "orbit:ready" }, { type: "ready", pane: 0 }, { type: "ready", pane: 1 },
    { type: "orbit:focus", meta: { key: "k1", sessionId: "s1" }, have: { key: "k1", rev: 4, from: null }, restore: true });
  assert.deepEqual(await asked(at + 1), ["k1", "4", null]);
  assert.deepEqual((await a.next((g) => g.type === "init")).meta, { key: "k1", sessionId: "s1" }, "bound by what the page kept");
  const snap = await a.next((g) => g.type === "snapshot");
  assert.deepEqual([snap.data.since, snap.data.meta.title], [4, "Checkout flow"], "the delta, with the session as Kepler has it");
  await a.next((g) => g.type === "orbit:sessions");
  await a.post({ type: "host:bye" });
  a.close();
  // Its session runs under another key now (woken): the page hears the rekey, the chat starts whole on it.
  const b = await client("orbit");
  at = streamAsks.length;
  await b.post({ type: "host:visible", visible: true }, { type: "orbit:ready" }, { type: "orbit:focus", meta: { key: "k-before", sessionId: "s2" }, have: { key: "k-before", rev: 9, from: null }, restore: true });
  assert.deepEqual(await b.next((g) => g.type === "orbit:rekey"), { event: "m", type: "orbit:rekey", from: "k-before", to: "k2", pane: 0 });
  await until(() => streamAsks.slice(at).some(([k]) => k === "k2"));
  // The new key's ask is the whole chat. Not "the last ask": the old key's, aborted by the rebind, may reach the server
  // after it on its own connection (CI on macOS, 2026-12-17) — its answer goes nowhere.
  assert.deepEqual(streamAsks.slice(at).find(([k]) => k === "k2"), ["k2", null, null]);
  assert.equal((await b.next((g) => g.type === "snapshot" && g.data.meta?.key === "k2")).data.since, undefined);
  await b.post({ type: "host:bye" });
  b.close();
  // On its way (it had Kepler started again): waited for, then bound to what it became.
  const w = await client("orbit");
  onTheWay = ["s-late"];
  await w.post({ type: "host:visible", visible: true }, { type: "orbit:ready" }, { type: "orbit:focus", meta: { key: "k-early", sessionId: "s-late" }, restore: true });
  await new Promise((r) => setTimeout(r, 200));
  SESSIONS.push({ ...SESSIONS[1], key: "k-late", sessionId: "s-late" });
  onTheWay = [];
  const heard = await w.next((g) => g.type === "orbit:rekey" || g.type === "orbit:unfocus");
  SESSIONS.pop();
  assert.deepEqual(heard, { event: "m", type: "orbit:rekey", from: "k-early", to: "k-late", pane: 0 });
  await w.post({ type: "host:bye" });
  w.close();
  // Gone: back to the list, the pane let go — shown again, it asks no stream.
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" }, { type: "orbit:focus", meta: { key: "k-gone", sessionId: "s-gone" }, have: { key: "k-gone", rev: 3, from: null }, restore: true });
  assert.deepEqual(await c.next((g) => g.type === "orbit:unfocus"), { event: "m", type: "orbit:unfocus", key: "k-gone", pane: 0 });
  await new Promise((r) => setTimeout(r, 100));
  at = streamAsks.length;
  await c.post({ type: "host:visible", visible: false }, { type: "host:visible", visible: true });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(streamAsks.length, at);
  await c.post({ type: "host:bye" });
  c.close();
});

test("a session tab binds the session its client names (a key alone is looked up) and its chat starts on it", async () => {
  const c = await client("session");
  await c.next((g) => g.event === "hello");
  await c.post({ type: "host:visible", visible: true }, { type: "host:bind", meta: { key: "k2" } }, { type: "ready" });
  const init = await c.next((g) => g.type === "init");
  assert.equal(init.meta.sessionId, "s2");
  const snap = await c.next((g) => g.type === "snapshot");
  assert.equal(snap.data.meta.title, "Operator");
  assert.ok(c.got.some((g) => g.type === "host:title" && g.title === "Operator"));
  await c.post({ type: "host:bye" });
  c.close();
});

test("a VS Code window's own channel (page ide): a diff goes to the window used last, its close to every window", async () => {
  const one = await client("ide"), two = await client("ide");
  await one.next((g) => g.event === "hello");
  await two.next((g) => g.event === "hello");
  await one.post({ type: "host:visible", visible: true }, { type: "ide:focus", focused: true });
  await new Promise((r) => setTimeout(r, 20));
  await two.post({ type: "host:visible", visible: true }, { type: "ide:focus", focused: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ide.connected(), 2);
  const diff = { id: "q1", file: "C:/Git/x/a.js", title: "a.js ↔ Claude's change", left: null, right: "b\n", ask: { key: "k1", id: "q1" } };
  assert.equal(ide.showDiff(diff), true);
  assert.deepEqual(await two.next((g) => g.type === "host:diff"), { event: "m", ...diff, type: "host:diff" });
  assert.ok(!one.got.some((g) => g.type === "host:diff"), "not in the window left before");
  ide.closeDiff("q1");
  await one.next((g) => g.type === "host:diffClose" && g.id === "q1");
  await two.next((g) => g.type === "host:diffClose" && g.id === "q1");
  await one.post({ type: "host:bye" });
  await two.post({ type: "host:bye" });
  one.close();
  two.close();
  assert.equal(ide.showDiff(diff), false, "no window: no diff");
});

test("a chat's Open diff is the item's diff route; refused (no VS Code window), the chat hears why", async () => {
  const c = await client("session");
  await c.post({ type: "host:visible", visible: true }, { type: "host:bind", meta: { key: "k2" } }, { type: "ready" });
  await c.next((g) => g.type === "snapshot");
  await c.post({ type: "openDiff", id: "t1" }, { type: "openDiff", id: "t-none" });
  assert.match((await c.next((g) => g.type === "error")).error, /No VS Code window/);
  assert.deepEqual([...diffPosts].sort(), ["k2/t-none", "k2/t1"], "both asked (side by side: in either order)");
  await c.post({ type: "host:bye" });
  c.close();
});

test("a VS Code window answers the diagnostics Kepler asks it for on its channel, by the question's id", async () => {
  const w = await client("ide");
  await w.next((g) => g.event === "hello");
  await w.post({ type: "host:visible", visible: true });
  await new Promise((r) => setTimeout(r, 20));
  const pending = ide.diagnostics({ path: "C:/Git/x/a.ts" });
  const asked = await w.next((g) => g.type === "host:diagnostics");
  assert.equal(asked.path, "C:/Git/x/a.ts");
  await w.post({ type: "host:reply", rid: asked.rid, value: [{ file: "C:/Git/x/a.ts", line: 3, column: 7, severity: 0, message: "Cannot find name 'x'.", source: "ts", code: 2304 }] });
  assert.deepEqual(await pending, { windows: 1, answered: 1, problems: [{ file: "C:/Git/x/a.ts", line: 3, column: 7, severity: 0, message: "Cannot find name 'x'.", source: "ts", code: 2304 }], timeoutMs: 5000 });
  await w.post({ type: "host:bye" });
  w.close();
});

test("a chat asks its session's slash commands once and hears them labelled with the session's key", async () => {
  const c = await client("session");
  await c.next((g) => g.event === "hello");
  await c.post({ type: "host:visible", visible: true }, { type: "host:bind", meta: { key: "k1" } }, { type: "ready" });
  await c.next((g) => g.type === "snapshot");
  await c.post({ type: "commands" });
  const got = await c.next((g) => g.type === "commands");
  assert.deepEqual(got.data, { key: "k1", commands: [{ name: "compact", description: "Free up context", argumentHint: "<instructions>", aliases: [] }] });
  await c.post({ type: "host:bye" });
  c.close();
});

test("a chat whose ask for the slash commands failed hears so for that session — it asks again with the next snapshot — and why", async () => {
  const c = await client("session");
  await c.next((g) => g.event === "hello");
  await c.post({ type: "host:visible", visible: true }, { type: "host:bind", meta: { key: "k-cold" } }, { type: "ready" });
  await c.next((g) => g.type === "snapshot");
  await c.post({ type: "commands" });
  assert.deepEqual((await c.next((g) => g.type === "commands")).data, { key: "k-cold", commands: null });
  assert.match((await c.next((g) => g.type === "error")).error, /Kepler restarts/);
  await c.post({ type: "host:bye" });
  c.close();
});

test("a message sent with what the editor shows carries it to Kepler, path, lines and text; one without it says none", async () => {
  const c = await client("session");
  await c.next((g) => g.event === "hello");
  await c.post({ type: "host:visible", visible: true }, { type: "host:bind", meta: { key: "k2" } }, { type: "ready" });
  await c.next((g) => g.type === "snapshot");
  const ide = { path: "C:/Git/Kepler/assistant/sessionHost.js", selection: { startLine: 12, endLine: 30, text: "function inbox() {}" } };
  await c.post({ type: "send", text: "Why?", images: [], files: [], ide }, { type: "send", text: "And?", images: [], files: [] });
  const end = Date.now() + 3000;
  while (messagePosts.length < 2 && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(messagePosts, [["k2", { text: "Why?", images: [], files: [], ide }], ["k2", { text: "And?", images: [], files: [], ide: null }]]);
  await c.post({ type: "host:bye" });
  c.close();
});

test("the session's voice: switched on by a chat, its messages carry who speaks, what it says comes back for the page to play — and its stream goes on while the page is covered", async () => {
  const c = await client("session");
  await c.next((g) => g.event === "hello");
  await c.post({ type: "host:visible", visible: true }, { type: "host:bind", meta: { key: "k-voice" } }, { type: "ready" });
  await c.next((g) => g.type === "snapshot");
  const n = messagePosts.length;
  await c.post({ type: "voice", mode: "talk", client: "tab-0" }, { type: "send", text: "Hi", client: "tab-0" }, { type: "talk", id: "r1", after: "t1" });
  assert.deepEqual((await c.next((g) => g.type === "talk")).data, { key: "k-voice", id: "r1", text: "said r1 after t1", audio: "bXAz" });
  assert.equal((await c.next((g) => g.type === "talk" && g.data.audio === "bXA0")).data.text, "More.");
  assert.deepEqual((await c.next((g) => g.type === "talk" && g.data.end)).data, { key: "k-voice", id: "r1", end: true });
  assert.deepEqual(voicePosts, [{ mode: "talk", client: "tab-0" }]);
  assert.equal(messagePosts[n][1].client, "tab-0");
  await c.next((g) => g.type === "meta" && g.data.voiceAt === "tab-0");
  await c.post({ type: "host:visible", visible: false });
  voiceStream.write('event: item\ndata: {"id":"i1","kind":"result","ok":true,"rev":8}\n\n');
  assert.equal((await c.next((g) => g.type === "item")).data.id, "i1");
  await c.post({ type: "host:bye" });
  c.close();
});

test("a session tab's Run in background is the host's call; Claude Code's refusal comes back to the chat as its error", async () => {
  const c = await client("session");
  await c.next((g) => g.event === "hello");
  await c.post({ type: "host:visible", visible: true }, { type: "host:bind", meta: { key: "k1" } }, { type: "ready" });
  await c.next((g) => g.type === "snapshot");
  await c.post({ type: "background", toolUseId: "t1" }, { type: "background" }, { type: "background", toolUseId: "t-gone" });
  assert.match((await c.next((g) => g.type === "error")).error, /does not run in the foreground/);
  // Each a call of its own, fired as it comes: they may reach the server in any order.
  const byTask = (xs) => [...xs].sort((x, y) => String(x[1]).localeCompare(String(y[1])));
  assert.deepEqual(byTask(bgMoves), byTask([["k1", "t1"], ["k1", null], ["k1", "t-gone"]])); // Ctrl+B: no call, every foreground task
  await c.post({ type: "host:bye" });
  c.close();
});

test("a pin in a session tab is the POST of { id, pinned }, and the list Kepler sends on the session's stream reaches the page", async () => {
  const c = await client("session");
  await c.next((g) => g.event === "hello");
  await c.post({ type: "host:visible", visible: true }, { type: "host:bind", meta: { key: "k1" } }, { type: "ready" });
  await c.next((g) => g.type === "snapshot");
  await c.post({ type: "pin", id: "m1:1", pinned: true });
  const got = await c.next((g) => g.type === "bookmarks");
  assert.deepEqual(got.data.map((p) => p.id), ["m1:1"]);
  assert.deepEqual(pinPosts, [["k1", { id: "m1:1", pinned: true }]]);
  await c.post({ type: "host:bye" });
  c.close();
});

test("after a restart of Kepler the voice comes back by itself: a chat behind the orbit is told its session once it is awake, and hears it out of sight", async () => {
  const c = await client("orbit");
  onTheWay = ["s-mine"];
  await c.post({ type: "host:visible", visible: true }, { type: "ready", pane: 0, client: "phone-0" }, { type: "ready", pane: 1, client: "phone-1" }, { type: "host:visible", visible: false });
  await new Promise((r) => setTimeout(r, 200));
  SESSIONS.push({ ...SESSIONS[1], key: "k-voice", sessionId: "s-mine", voice: "talk", voiceAt: "phone-0" });
  onTheWay = [];
  const heard = await c.next((g) => g.type === "orbit:hear");
  SESSIONS.pop();
  assert.equal(heard.meta.key, "k-voice");
  // The page gives it to its first chat: its stream comes though nobody sees the page.
  await c.post({ type: "orbit:focus", pane: 0, meta: { key: "k-voice", sessionId: "s-mine", voice: "talk", voiceAt: "phone-0" } });
  await c.next((g) => g.type === "snapshot" && g.pane === 0);
  // A chat nobody listens to rests as ever.
  const at = streamAsks.length;
  await c.post({ type: "orbit:focus", pane: 1, meta: { key: "k2", sessionId: "s2", voice: "talk", voiceAt: "pc-0" } });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(streamAsks.length, at);
  await c.post({ type: "host:bye" });
  c.close();
});

// Until a condition holds (3 s at most).
async function until(cond, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  assert.ok(cond(), "not come in time");
}
// An orbit's host of its own, shown, the page's messages handed in by the test: what it posts (got), each also to
// onSend(m, host) — the page's answer as it comes.
function orbitHost(t, onSend = () => {}) {
  const got = [];
  const host = createOrbitHosts({ base, active }).createHost({ page: "orbit", ui: { tell() {}, ask: async () => null }, send: (m) => { got.push(m); onSend(m, host); } });
  t.after(() => host.dispose());
  host.visible(true);
  return { host, got };
}
const keyOf = (m) => m.meta?.key ?? m.data?.meta?.key ?? m.data?.key ?? m.data?.id;

test("a chat's stream stopped — its pane bound to another session — handles none of the blocks it still held", async (t) => {
  // The tap on another session comes right as the first block of k-burst's chunk reaches the page (a bind after a
  // look-up's await falls between two blocks the same way).
  const { host, got } = orbitHost(t, (m, h) => {
    if (m.type === "snapshot" && m.data.meta.key === "k-burst") h.handle({ type: "orbit:focus", meta: SESSIONS[1], pane: 0 });
  });
  await host.handle({ type: "orbit:focus", meta: { key: "k-burst", sessionId: "s-burst" }, pane: 0 });
  await until(() => got.some((m) => m.type === "snapshot" && m.data.meta.key === "k2"));
  const bound = got.findIndex((m) => m.type === "init" && m.meta.key === "k2");
  assert.deepEqual(got.slice(bound).filter((m) => m.pane === 0).map((m) => [m.type, keyOf(m)]), [["init", "k2"], ["snapshot", "k2"]], "nothing of k-burst after it");
  // Its meta stayed k2's: a message goes there.
  await host.handle({ type: "send", text: "Still k2?", pane: 0 });
  await until(() => messagePosts.some(([, b]) => b.text === "Still k2?"));
  assert.equal(messagePosts.find(([, b]) => b.text === "Still k2?")[0], "k2");
});

// A restored focus (the page's first batch) and what comes with it or after it while the host looks its session up.
const restoring = { type: "orbit:focus", meta: { key: "k1", sessionId: "s1" }, have: { key: "k1", rev: 4, from: null }, restore: true };

test("a restored focus that a newer focus overtook while its session was looked up leaves the pane to the newer one", async (t) => {
  const { host, got } = orbitHost(t);
  const at = streamAsks.length;
  host.handle({ type: "ready", pane: 0 });
  host.handle(restoring);
  host.handle({ type: "orbit:focus", meta: SESSIONS[1], pane: 0 }); // his tap on k2 in the same batch
  await until(() => got.some((m) => m.type === "snapshot" && m.data.meta.key === "k2"));
  await new Promise((r) => setTimeout(r, 150)); // the look-up's answer is in
  assert.equal(streamAsks.slice(at).at(-1)[0], "k2", "k2's stream the last asked");
  assert.ok(!got.some((m) => m.type === "orbit:rekey" || m.type === "orbit:unfocus"));
  await host.handle({ type: "send", text: "To k2", pane: 0 });
  await until(() => messagePosts.some(([, b]) => b.text === "To k2"));
  assert.equal(messagePosts.find(([, b]) => b.text === "To k2")[0], "k2");
});

test("a restored focus whose look-up fails stays bound by its key: its chat is not left on Updating…", async (t) => {
  const { host, got } = orbitHost(t);
  const at = streamAsks.length;
  sessionsFail = 1;
  host.handle({ type: "ready", pane: 0 });
  host.handle(restoring);
  await until(() => got.some((m) => m.type === "snapshot" && m.pane === 0));
  assert.deepEqual(streamAsks.slice(at), [["k1", "4", null]]);
  await until(() => sessionsFail === 0); // its look-up was asked, and failed
});

test("a message sent from the restored chat before its session was looked up goes to it, not nowhere", async (t) => {
  const { host } = orbitHost(t);
  host.handle({ type: "ready", pane: 0 });
  host.handle(restoring);
  host.handle({ type: "send", text: "Typed into the cache's chat", pane: 0 });
  await until(() => messagePosts.some(([, b]) => b.text === "Typed into the cache's chat"));
  assert.equal(messagePosts.find(([, b]) => b.text === "Typed into the cache's chat")[0], "k1");
});

test("a chat that lacks what went to it asks again from what it has: its stream from the page's own cursor, another session's the whole", async () => {
  const c = await client("orbit");
  const at = streamAsks.length;
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" }, { type: "ready", pane: 0 }, { type: "orbit:focus", meta: SESSIONS[0], pane: 0, have: { key: "k1", rev: 5, from: "i3" } });
  assert.equal((await c.next((g) => g.type === "snapshot")).key, "k1", "a stream's posts carry its session's key");
  // The host sent it up to rev 7 (its snapshot); the page's items end at 6 — one lost on the way.
  await c.post({ type: "catchUp", pane: 0, have: { key: "k1", rev: 6, from: "i3" } });
  await until(() => streamAsks.length >= at + 2);
  assert.deepEqual(streamAsks[at + 1], ["k1", "6", "i3"]);
  // A cursor of another session's (the page's chat switched meanwhile): the whole of this one.
  await c.post({ type: "catchUp", pane: 0, have: { key: "k2", rev: 6, from: null } });
  await until(() => streamAsks.length >= at + 3);
  assert.deepEqual(streamAsks[at + 2], ["k1", null, null]);
  await c.post({ type: "host:bye" });
  c.close();
});

test("the items a page holds cut come whole with its delta, once: a later rest asks for none", async () => {
  const c = await client("orbit");
  const at = streamAsks.length;
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" }, { type: "ready", pane: 0 },
    { type: "orbit:focus", meta: SESSIONS[0], pane: 0, have: { key: "k1", rev: 5, from: "i3", cut: ["t1", "t:2"] } });
  await until(() => streamAsks.length >= at + 1);
  assert.deepEqual(streamAsks[at], ["k1", "5", "i3", "t1,t:2"]);
  await c.next((g) => g.type === "snapshot");
  await c.post({ type: "host:visible", visible: false });
  await c.post({ type: "host:visible", visible: true });
  await until(() => streamAsks.length >= at + 2);
  assert.deepEqual(streamAsks[at + 1], ["k1", "7", "i3"]);
  await c.post({ type: "host:bye" });
  c.close();
});

test("a kept host's chat pane: the reloaded page's first batch — its chats' ready before visible — starts no stream of what the page before followed", async () => {
  const before = await client("orbit");
  await before.post({ type: "host:visible", visible: true }, { type: "orbit:ready" }, { type: "ready", pane: 0 }, { type: "orbit:focus", meta: SESSIONS[0], pane: 0 });
  await before.next((g) => g.type === "snapshot");
  before.close(); // the page goes; its host stays for the grace, hidden
  await new Promise((r) => setTimeout(r, 100));
  const again = await client("orbit", before.id);
  assert.deepEqual(await again.next((g) => g.event === "hello"), { event: "hello", fresh: false });
  const at = streamAsks.length;
  await again.post({ type: "orbit:ready" }, { type: "ready", pane: 0 }, { type: "host:visible", visible: true });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(streamAsks.length, at, "no stream of k1 asked and aborted");
  await again.post({ type: "host:bye" });
  again.close();
});

// The page's catch-up bar (media/session.js and media/orbit.js wait for word that what they show is
// current): a snapshot, even a delta with nothing in it; "current" when the stream ran on; the list again.
test("a chat's delta with nothing new is still its snapshot: the page hears it is current", async (t) => {
  const { host, got } = orbitHost(t);
  const at = streamAsks.length;
  await host.handle({ type: "orbit:focus", meta: SESSIONS[0], pane: 0, have: { key: "k1", rev: 7, from: null } });
  await until(() => got.some((m) => m.type === "snapshot" && m.pane === 0));
  assert.deepEqual(streamAsks[at], ["k1", "7", null]);
  const snap = got.find((m) => m.type === "snapshot");
  assert.equal(snap.key, "k1");
  assert.equal(snap.data.since, 7);
  assert.deepEqual(snap.data.items, []);
});

test("shown again while its streams ran on, each chat hears it is current and the list comes again; hidden first, the streams start again", async (t) => {
  const { host, got } = orbitHost(t);
  await until(() => got.some((m) => m.type === "orbit:sessions"));
  await host.handle({ type: "orbit:focus", meta: SESSIONS[0], pane: 0 });
  await host.handle({ type: "orbit:focus", meta: SESSIONS[1], pane: 1 });
  await until(() => got.filter((m) => m.type === "snapshot").length === 2);
  const at = streamAsks.length, lists = got.filter((m) => m.type === "orbit:sessions").length;
  // Shown again without a hidden (the app's word after a load, a hidden lost on the way): no stream starts again.
  host.visible(true);
  assert.deepEqual(got.filter((m) => m.type === "current").map((m) => [m.key, m.pane]), [["k1", 0], ["k2", 1]]);
  assert.equal(got.filter((m) => m.type === "orbit:sessions").length, lists + 1, "the list its stream sent last, again");
  assert.equal(streamAsks.length, at);
  // Hidden and shown: each chat's stream again from what it has — its snapshot the word, no "current".
  const before = got.length;
  host.visible(false);
  host.visible(true);
  await until(() => got.slice(before).filter((m) => m.type === "snapshot").length === 2);
  assert.ok(!got.slice(before).some((m) => m.type === "current"));
  assert.deepEqual(streamAsks.slice(at).map(([k, since]) => [k, since]).sort(), [["k1", "7"], ["k2", "7"]]);
});

test("a chat whose text streamed on while hidden hears it is current when it shows again", async (t) => {
  const { host, got } = orbitHost(t);
  await host.handle({ type: "orbit:focus", meta: SESSIONS[0], pane: 0 });
  await until(() => got.some((m) => m.type === "snapshot"));
  streams.get("k1").write(`event: item\ndata: ${JSON.stringify({ id: "w1", kind: "text", text: "", streaming: true, rev: 8 })}\n\n`);
  await until(() => got.some((m) => m.type === "item" && m.data.id === "w1"));
  const at = streamAsks.length;
  host.visible(false); // a text streams in: its stream stays
  host.visible(true);
  assert.deepEqual(got.filter((m) => m.type === "current").map((m) => [m.key, m.pane, m.rev]), [["k1", 0, 8]], "with the last it sent, for a page that did not get all of it");
  assert.equal(streamAsks.length, at, "no stream started again");
});

test("the Media station's calls reach /api/spotify/… and come back by their req; Kepler's refusal says why; no other route", async () => {
  const c = await client("orbit");
  await c.post({ type: "orbit:media", req: 1, method: "GET", path: "/spotify/library" });
  const lib = await c.next((g) => g.type === "orbit:mediaReply" && g.req === 1);
  assert.deepEqual([lib.ok, lib.data.playlists[0].kind], [true, "radio"]);
  await c.post({ type: "orbit:media", req: 2, method: "DELETE", path: "/spotify/playlists/r1" });
  const refused = await c.next((g) => g.type === "orbit:mediaReply" && g.req === 2);
  assert.deepEqual([refused.ok, refused.error, refused.code, refused.status], [false, "Radio plays from it.", "RADIO_ON", 409]);
  await c.post({ type: "orbit:media", req: 3, method: "GET", path: "/git/repos" });
  const other = await c.next((g) => g.type === "orbit:mediaReply" && g.req === 3);
  assert.deepEqual([other.ok, other.error], [false, "not a Media station route"]);
  c.close();
});

// ── Kepler himself, to talk to (the orbit's bar) ──
const streamed = (got, id) => got.filter((m) => m.type === "orbit:keplerStream" && m.id === id).map((m) => m.line);

test("a question from the orbit on the phone says so: the host asks over loopback for it", async () => {
  const channels = createChannels({ createHost: createOrbitHosts({ base, active }).createHost });
  const got = [], id = `phone-client-${Date.now()}`;
  const sink = { send: (event, data) => got.push(data), end() {} };
  channels.attach(id, "orbit", sink, { origin: "phone" });
  channels.post(id, [{ type: "orbit:keplerAsk", id: "p1", text: "Fix the build" }]);
  await until(() => got.some((m) => m.type === "orbit:keplerStream" && m.line.type === "answer"));
  assert.deepEqual([askBodies.at(-1).sentence, askBodies.at(-1).origin], ["Fix the build", "phone"]);
  channels.post(id, [{ type: "host:bye" }]);
});

test("a question from the bar goes to /api/ask-deep in the dashboard's thread with its screenshots; its lines reach the page as they stream, the deltas gathered", async () => {
  const c = await client("orbit");
  await c.next((g) => g.event === "hello");
  const img = { type: "image/png", data: "cG5n", name: "screenshot-1.png" };
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" }, { type: "orbit:keplerAsk", id: "a1", text: "What is open?", images: [img] });
  await c.next((g) => g.type === "orbit:keplerStream" && g.line.type === "answer");
  assert.deepEqual(askBodies.at(-1), { sentence: "What is open?", chatId: "dashboard:owner", senderName: "Alex", origin: "pc", images: [img] });
  assert.deepEqual(streamed(c.got, "a1").map((l) => [l.type, l.name ?? l.text ?? l.answer]),
    [["tool", "mcp__tracker__search"], ["delta", "Three tickets open."], ["answer", "Three tickets open."]]);
  await c.post({ type: "host:bye" });
  c.close();
});

test("the thread on the panel's opening: the dashboard's turns and Kepler's own words in order; an ask under way comes with it for a reloaded page, and a second waits its turn", async (t) => {
  const { host, got } = orbitHost(t);
  await host.handle({ type: "orbit:keplerAsk", id: "a2", text: "wait" });
  await until(() => streamed(got, "a2").some((l) => l.type === "delta"));
  await host.handle({ type: "orbit:keplerAsk", id: "a3", text: "noch eine" });
  assert.deepEqual(streamed(got, "a3"), [{ type: "error", message: "Kepler is still answering the last one." }]);
  await host.handle({ type: "orbit:ready" }); // the page loaded again: Kepler answers on
  await host.handle({ type: "orbit:keplerHistory" });
  await until(() => got.some((m) => m.type === "orbit:keplerHistory"));
  const h = got.find((m) => m.type === "orbit:keplerHistory");
  assert.deepEqual(h.items, [
    { ts: "2026-11-26T08:00:00.000Z", from: "owner", text: "What is next?" },
    { ts: "2026-11-26T08:00:00.000Z", from: "kepler", text: "Three meetings." },
    { ts: "2026-11-26T09:00:00.000Z", from: "proactive", text: "The staging alert cleared", severity: "info" },
    { ts: "2026-11-26T10:00:00.000Z", from: "owner", text: "Just asked" },
  ]);
  assert.deepEqual(h.pending, { id: "a2", question: "wait", images: 0, tools: [{ name: "mcp__tracker__search", detail: "project = PROJ" }], text: "Three tickets open." });
  askRelease();
  await until(() => streamed(got, "a2").some((l) => l.type === "answer"));
  got.length = 0;
  await host.handle({ type: "orbit:keplerHistory" });
  await until(() => got.some((m) => m.type === "orbit:keplerHistory"));
  assert.equal(got.find((m) => m.type === "orbit:keplerHistory").pending, null);
});

test("an answer that breaks off, or a question Kepler turns away, ends the ask with why", async (t) => {
  const { host, got } = orbitHost(t);
  await host.handle({ type: "orbit:keplerAsk", id: "c1", text: "cut" });
  await until(() => streamed(got, "c1").some((l) => l.type === "error"));
  assert.deepEqual(streamed(got, "c1").map((l) => l.type), ["tool", "delta", "error"]);
  assert.equal(streamed(got, "c1").at(-1).message, "the answer broke off");
  await host.handle({ type: "orbit:keplerAsk", id: "c2", text: "refuse" });
  await until(() => streamed(got, "c2").length);
  assert.deepEqual(streamed(got, "c2"), [{ type: "error", message: "deep mode is dashboard-only" }]);
});

test("a reply read aloud: its speech for the page to play, or why there is none", async (t) => {
  const { host, got } = orbitHost(t);
  await host.handle({ type: "orbit:keplerSpeak", id: "r1", text: "Three tickets open." });
  await host.handle({ type: "orbit:keplerSpeak", id: "r2", text: "fail" });
  await until(() => got.filter((m) => m.type === "orbit:keplerSpeech").length === 2);
  const speech = (id) => got.find((m) => m.type === "orbit:keplerSpeech" && m.id === id);
  assert.equal(Buffer.from(speech("r1").audio, "base64").toString(), "mp3:Three tickets open.");
  assert.equal(speech("r2").error, "TTS down");
});

test("what Kepler said on his own since the page loaded comes as the orbit shows, once", async (t) => {
  proactiveNow.push({ ts: new Date(Date.now() - 3_600_000).toISOString(), message: "from before the page", severity: "info" });
  proactiveNow.push({ ts: new Date(Date.now() + 1000).toISOString(), message: "Build red on master", severity: "warn" });
  proactiveNow.push({ ts: new Date(Date.now() + 2000).toISOString(), message: "and green again", severity: "info" });
  const { host, got } = orbitHost(t); // shown: it reads at once
  await until(() => got.some((m) => m.type === "orbit:keplerProactive"));
  assert.deepEqual(got.find((m) => m.type === "orbit:keplerProactive").items.map((i) => [i.from, i.text, i.severity]),
    [["proactive", "Build red on master", "warn"], ["proactive", "and green again", "info"]]);
  host.visible(false);
  host.visible(true);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(got.filter((m) => m.type === "orbit:keplerProactive").length, 1);
  proactiveNow.length = 0;
});

test("dictation into the bar: recording, the words as they come, the settled text at the stop; a cancel throws it away", async (t) => {
  const { host, got } = orbitHost(t);
  const said = () => got.filter((m) => m.type === "orbit:keplerDictation").map(({ state, text }) => (text == null ? state : `${state}:${text}`));
  dictationCalls.length = 0;
  await host.handle({ type: "orbit:keplerDictate", action: "start" });
  await until(() => said().includes("live:Hello Kep"));
  await host.handle({ type: "orbit:keplerDictate", action: "stop" });
  await until(() => said().includes("idle:Hello Kepler"));
  assert.deepEqual(said(), ["recording", "live:Hello Kep", "idle:Hello Kepler"]);
  await host.handle({ type: "orbit:keplerDictate", action: "start" });
  await until(() => said().filter((s) => s === "recording").length === 2);
  await host.handle({ type: "orbit:keplerDictate", action: "cancel" });
  await until(() => said().at(-1) === "idle");
  assert.deepEqual(dictationCalls, ["start", "stop", "start", "cancel"]);
});

test("a plugin's message from the page reaches the plugin router and its answer comes back to that page", async () => {
  const c = await client("orbit");
  await c.post({ type: "host:visible", visible: true }, { type: "orbit:ready" });
  await c.post({ type: "plugin", plugin: "acme-tracker", msg: "count", data: null, rid: 5 });
  const r = await c.next((g) => g.type === "plugin:reply" && g.rid === 5);
  assert.deepEqual([r.ok, r.error], [false, 'no active plugin "acme-tracker"']);
  await c.post({ type: "host:bye" });
  c.close();
});
