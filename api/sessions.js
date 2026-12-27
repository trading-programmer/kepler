import express from "express";
import { mediaOf, start, send, answer, interrupt, background, stopTask, setMode, setModel, setEffort, setVoice, setSpeaker, speakerOf, rename, close, attach, list, hosts, providers, isProviderReady, recentSessions, recentAcp, claudeCodeSessions, setChrome, sessionRepo, tallyRepos, providerModels, commands, overview, onChange, dormant, madeBy, wake, waking, speaking, forget, showDiff, pin, pinsOf, turnText, spokenOf, saidAsWritten, writtenOf, fork, roundList, roundFiles, roundFile, roundAt, roundStory, setRoundSketch, roundReview, setReviewed } from "../assistant/sessionHost.js";
import { drawRound } from "../assistant/roundSketch.js";
import { forOwner } from "../assistant/claudeReserve.js";
import { chatModel } from "../core/llm.js";
import { readout, talk, asWritten, warmTalk } from "../assistant/sessionReadout.js";
import { speakers, warmTts } from "../assistant/tts.js";
import { floor } from "../assistant/floor.js";
import { playMs } from "../assistant/audioFile.js";
import { createHandsFree } from "../assistant/handsFree.js";
import { ownerVoice } from "../assistant/ownerVoice.js";
import { aside } from "../assistant/sessionAside.js";
import { sessionMap } from "../assistant/sessionMap.js";
import { startDictation, stopDictation, cancelDictation, attachDictation, pageDictation } from "../assistant/dictation.js";
import { deckState, onDeckChange } from "../assistant/deck.js";
import { agentQuota } from "../assistant/agents/quota.js";
import { hide, unhidden, unhideAll } from "../assistant/orbitHidden.js";
import { archive, withArchive } from "../assistant/orbitArchive.js";
import { jobOf } from "../assistant/operator.js";
import { assistantName } from "../core/identity.js";
import { claudeReserve } from "../assistant/claudeReserve.js";
import { getConfig } from "../core/config.js";

// The sessions Kepler drives itself (assistant/sessionHost.js): the VS Code session tab starts and resumes them, follows
// one over SSE, and sends the owner's messages, answers, interrupts and mode changes.
const OWNER_TALKS_MS = 5_000;

export default function createSessionsRouter() {
  const handsFree = createHandsFree({ send: (key, text, client) => send(key, text, { client }), interrupt, onTaken: (key) => { try { setVoice(key, "talk"); } catch (e) { if (e.status !== 404) throw e; } } }); // that session may have ended
  const router = express.Router();

  // Thrown errors become { error } responses with their status (400/404/409), else 500.
  const handle = (fn) => async (req, res) => {
    try {
      res.json(await fn(req, res));
    } catch (e) {
      res.status(e.status ?? 500).json({ error: e.message });
    }
  };

  // Open in Claude Code (the panel or a terminal): the deck has it from the hooks, and Kepler does not host it. The
  // deck keeps a session whose window closed until its prune (no SessionEnd then), so force overrides this.
  const openElsewhere = (sessionId) => !hosts(sessionId) && deckState().some((d) => d.id === sessionId);

  router.get("/sessions", handle(() => ({ sessions: list(), waking: waking() })));

  // Resume's list (Open Session…): Claude Code's sessions and each ACP agent's (Copilot's), newest
  // first. One Kepler keeps (dormant()) is marked so — woken as it ran — and listed even where its agent's list lacks it;
  // an ACP name is the one Kepler kept (Copilot renames nothing). An agent that could not be read says why in errors.
  // ?providers=claude (a comma list): those providers' only — a new session's folder picker (assistant/orbitHost.js) does
  // not wait for Copilot's look, a process of its own.
  router.get("/sessions/recent", handle(async (req) => {
    const only = req.query.providers ? new Set(String(req.query.providers).split(",")) : null;
    const wanted = (provider) => !only || only.has(provider);
    const errors = {};
    // The owner's own sessions (Claude Code's, Copilot's) stay off a demo or a shared screen, as on the orbit's cards:
    // Kepler's kept ones (dormant) are the instance's own.
    const owners = !ownersOut();
    const [claude, ...acp] = await Promise.all([
      owners && wanted("claude") && isProviderReady("claude") ? recentSessions().then((l) => l.map((s) => ({ ...s, provider: "claude" }))) : [],
      ...providers().filter((p) => owners && p.key !== "claude" && wanted(p.key)).map((p) => recentAcp(p.key).catch((e) => { errors[p.key] = e.message; return []; })),
    ]);
    const asleep = new Map(dormant().filter((k) => wanted(k.provider)).map((k) => [k.sessionId, k]));
    const listed = [...claude, ...acp.flat()];
    const rest = [...asleep.values()].filter((k) => !listed.some((s) => s.sessionId === k.sessionId))
      .map((k) => ({ sessionId: k.sessionId, provider: k.provider, title: k.title || k.sessionId, cwd: k.cwd, gitBranch: null, lastModified: Date.parse(k.lastAt) }));
    const sessions = [...listed, ...rest].sort((a, b) => b.lastModified - a.lastModified).map((s) => ({
      ...s, title: (s.provider !== "claude" && asleep.get(s.sessionId)?.title) || s.title,
      hosted: hosts(s.sessionId), dormant: asleep.has(s.sessionId), openElsewhere: s.provider === "claude" && openElsewhere(s.sessionId),
    }));
    return { sessions, errors };
  }));

  router.post("/sessions", handle(async (req) => {
    const { cwd, provider, model, permissionMode, effort, resume, chrome, prompt, files, force } = req.body ?? {};
    // The deck sees Claude Code's sessions only: a Copilot session is not checked.
    if (resume && !force && (provider ?? "claude") === "claude" && openElsewhere(resume)) throw Object.assign(new Error("Claude Code has this session open: two drivers would interleave its transcript"), { status: 409 });
    const meta = await start({ cwd, provider, model, permissionMode, effort, resume, chrome: chrome === true });
    // files: absolute paths the first prompt hands over (a mail's attachments), as "Attached files".
    if (prompt) send(meta.key, prompt, { files: Array.isArray(files) ? files.map(String) : [] });
    return meta;
  }));

  // A dormant session of Kepler's (one a restart ended) started again as it ran — unless the panel took it meanwhile.
  router.post("/sessions/wake", handle(async (req) => {
    const sessionId = String(req.body?.sessionId ?? "");
    if (openElsewhere(sessionId)) throw Object.assign(new Error("Claude Code has this session open: two drivers would interleave its transcript"), { status: 409 });
    return wake(sessionId);
  }));

  // The assistant's own session is kept for good (assistant/ownerSession.js): no list offers to end it, and nothing else does it by mistake.
  const stays = () => Object.assign(new Error(`${assistantName()}'s own session stays`), { status: 400 });
  router.delete("/sessions/dormant/:sessionId", handle((req) => { if (dormant().some((k) => k.owner && k.sessionId === req.params.sessionId)) throw stays(); forget(req.params.sessionId); return { ok: true }; }));
  // A card laid aside in an orbit ({ hidden: { key: its lastAt in ms } }): away on every device until it moves on.
  router.post("/sessions/archive", handle((req) => { if ([...list(), ...dormant()].some((s) => s.owner && s.sessionId === req.body?.sessionId)) throw stays(); archive(req.body?.sessionId, req.body?.on); pushOrbits(); return { ok: true }; }));
  router.post("/sessions/hide", handle((req) => { hide(req.body?.hidden); pushOrbits(); return { ok: true }; }));
  router.delete("/sessions/hide", handle(() => { unhideAll(); pushOrbits(); return { ok: true }; }));

  // A provider's models for the picker of a session on another one (Claude Code's or an ACP agent's).
  router.get("/sessions/models", handle(async (req) => ({ models: await providerModels(String(req.query.provider ?? "claude"), String(req.query.cwd ?? process.cwd())) })));

  // The orbit: every session at a glance — the ones Kepler drives, and those the Claude Code panel
  // or a terminal has open, as the deck knows them from the hooks (read only here: one driver per session). A Kepler
  // session fires the hooks too: the deck's entry of one it hosts stays out. Its live sessions only. Before the hooks fire, the panel's sessions of the last day from their transcripts (looked at on an
  // orbit's connect when older than 3 min, then every 3 min while one is open — each look costs a few hundred ms; titled as
  // the panel lists them); and Kepler's own a restart ended, dormant until a click wakes them. Each card's repo is the
  // one its transcript works in (sessionRepo, counted in the background), else its folder's.
  const RECENT_EVERY_MS = 180_000;
  const orbits = new Set(); // the push of each open orbit stream
  const pushOrbits = () => { for (const push of orbits) push(); };
  let recent = [], recentAt = 0, recentRead = null, recentTimer = null;
  // The owner's own Claude Code sessions (the panel's, a terminal's) stay off the orbit while sessions.userConfig is off:
  // a demo instance reads the owner's ~/.claude too, and its screen is shared.
  const ownersOut = () => getConfig().sessions?.userConfig === false;
  function readRecent() {
    if (recentRead || ownersOut()) return;
    recentRead = claudeCodeSessions(Date.now() - 86_400_000)
      .then((l) => {
        recent = l;
        pushOrbits();
        const ids = [...l, ...overview(), ...dormant(), ...deckState().filter((d) => !d.kind).map((d) => ({ sessionId: d.id }))].map((x) => x.sessionId);
        tallyRepos(ids).then(pushOrbits, (e) => console.warn(`[sessions] the repos of the sessions were not counted: ${e.message}`));
      }, (e) => console.warn(`[sessions] the panel's sessions were not read: ${e.message}`))
      .finally(() => { recentAt = Date.now(); recentRead = null; });
  }
  const repoOf = (cwd) => (cwd ? cwd.replace(/[\\/]+$/, "").split(/[\\/]/).pop() : null);
  // The deck's entries Kepler asks the owner on itself — a fact check (assistant/factChecks.js), an on-call alert
  // (brain/modules/onCall/alert.js), a driven session's question (assistant/operator.js): no session, so not a card
  // among the sessions (they showed as the panel's), but the orbit's side column, with their open card.
  const ASKING = /^(?:fact-check$|on-call:|operator:)/;
  // deck: deckState(), read once per push for both.
  function keplerAsks(deck) {
    return deck.filter((d) => ASKING.test(d.id) && d.card?.status === "open").map((d) => ({
      id: d.card.id, kind: d.card.kind ?? null, title: d.card.title ?? null, label: d.repo ?? null, result: d.card.result || null, question: d.card.question,
      options: d.card.options ?? [], help: d.card.help ?? null, createdAt: d.lastAt,
    }));
  }
  // A run some program started (claude -p, the Agent SDK: its transcript says so) is nobody's session to open: neither shown nor to be taken
  // over. Its hooks tell of it a moment before its transcript does, so one just begun waits for that.
  const JUST_MS = 20_000, begun = new Map(); // session id → when its hooks first told of it
  function byProgram({ id }) {
    const by = madeBy(id);
    if (by) { begun.delete(id); return by.startsWith("sdk-"); }
    if (!begun.has(id)) begun.set(id, Date.now());
    return Date.now() - begun.get(id) < JUST_MS;
  }
  function orbitSessions(deck) {
    const own = overview(), sleeping = dormant(), seen = recent;
    const taken = (id) => hosts(id) || own.some((o) => o.sessionId === id) || deck.some((d) => d.id === id) || sleeping.some((k) => k.sessionId === id);
    // A panel session the deck follows: the name the panel lists it under.
    const read = new Map(seen.map((r) => [r.sessionId, r]));
    const panel = ownersOut() ? [] : deck
      .filter((d) => !d.kind && !ASKING.test(d.id) && !hosts(d.id) && !own.some((o) => o.sessionId === d.id) && !byProgram(d))
      .map((d) => ({
        key: `panel:${d.id}`, kind: "panel", provider: "claude", sessionId: d.id, cwd: d.cwd, repo: sessionRepo(d.id) ?? d.repo,
        title: read.get(d.id)?.title ?? (String(d.prompt ?? "").split("\n")[0].slice(0, 120) || null),
        status: d.card?.status === "open" ? "waiting" : d.status, since: d.turnAt ?? d.lastAt, lastAt: d.lastAt,
        tail: d.card?.status === "open" ? d.card.question : d.command?.running ? d.command.text : d.edits?.at(-1)?.file ?? null,
        card: d.card?.status === "open" ? { id: d.card.id, question: d.card.question, options: d.card.options ?? [] } : null,
      }));
    const quiet = ownersOut() ? [] : seen.filter((r) => !taken(r.sessionId)).map((r) => {
      const at = new Date(r.lastModified).toISOString();
      return { key: `panel:${r.sessionId}`, kind: "panel", provider: "claude", sessionId: r.sessionId, cwd: r.cwd, repo: sessionRepo(r.sessionId) ?? repoOf(r.cwd), title: r.title, status: "idle", since: at, lastAt: at, tail: null };
    });
    const asleep = sleeping.filter((k) => !deck.some((d) => d.id === k.sessionId)).map((k) => ({
      key: `dormant:${k.sessionId}`, kind: "dormant", provider: k.provider, sessionId: k.sessionId, cwd: k.cwd, repo: sessionRepo(k.sessionId) ?? k.repo ?? repoOf(k.cwd),
      title: k.title, modelChoice: k.model, status: "dormant", since: k.lastAt, lastAt: k.lastAt, tail: k.said ?? null, ...(k.owner && { owner: true }),
    }));
    // operator: the task Kepler drives in it for the owner (assistant/operator.js).
    return [...own.map((o) => ({ ...o, kind: "kepler", repo: o.repo ?? repoOf(o.cwd), operator: jobOf(o.key) })), ...panel, ...quiet, ...asleep];
  }
  router.get("/sessions/orbit/stream", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.flushHeaders?.();
    // The gauges of the providers ready here: a Copilot-only install shows no Claude gauge, and the other way round.
    const readyQuotas = () => Object.fromEntries(providers().filter((p) => p.key === "claude" || p.key === "copilot").map((p) => [p.key, agentQuota(p.key)]));
    let last = "", timer = null, due = 0;
    const push = () => {
      clearTimeout(timer);
      timer = null;
      // With what runs out (assistant/agents/quota.js): the day's background budget on Claude — the orbit's gauge around
      // the sun — and whether background work is held (assistant/claudeReserve.js). And what Kepler asks on itself (keplerAsks). Less the cards the owner laid aside
      // (assistant/orbitHidden.js — on every device), how many for the orbit's "N hidden" chip.
      const deck = deckState();
      const every = orbitSessions(deck), sessions = withArchive(unhidden(every));
      const json = JSON.stringify({ sessions, hidden: every.length - sessions.length, asks: keplerAsks(deck), quotas: readyQuotas(), reserve: claudeReserve() });
      if (json !== last) { last = json; res.write(`event: sessions\ndata: ${json}\n\n`); }
    };
    // A push within ms, unless one is due sooner.
    const soon = (ms) => {
      if (timer && due <= Date.now() + ms) return;
      clearTimeout(timer);
      due = Date.now() + ms;
      timer = setTimeout(push, ms);
    };
    // The panel's sessions: read now when older than their interval, then every 3 min while an orbit is open (the
    // extension closes the stream while its orbit is hidden).
    if (Date.now() - recentAt > RECENT_EVERY_MS) readRecent();
    recentTimer ??= setInterval(readRecent, RECENT_EVERY_MS);
    orbits.add(push);
    push();
    // Kepler's sessions say when they change: a streamed token at most every 1.5 s (the card's tail may lag that much),
    // an item or a status within 300 ms; the deck when its hooks or Kepler change it (assistant/deck.js). What says nothing
    // (the budget, a repo counted, the deck's pruning) every 15 s.
    const off = onChange((key, event) => soon(event === "delta" ? 1500 : 300));
    const offDeck = onDeckChange(() => soon(300));
    const tick = setInterval(push, 15_000);
    const ping = setInterval(() => res.write(": ping\n\n"), 25000);
    req.on("close", () => {
      off(); offDeck(); clearInterval(tick); clearInterval(ping); clearTimeout(timer);
      orbits.delete(push);
      if (!orbits.size) { clearInterval(recentTimer); recentTimer = null; }
    });
  });

  // What a step gave to play (assistant/mediaTool.js), for the chat's player: in the ranges it asks for.
  router.get("/sessions/media/:session/:name", (req, res) => {
    const media = mediaOf(req.params.session, req.params.name);
    if (!media) return res.status(404).json({ error: "no longer kept" });
    res.set({ "Content-Type": media.type, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=86400" }).sendFile(media.file);
  });
  router.get("/sessions/:key/stream", (req, res) => {
    let detach;
    try {
      res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
      res.flushHeaders?.();
      // ?since=<rev>&from=<item id>&whole=<id>,<id>: what the client has already (assistant/sessionHost.js attach) — only
      // the rest comes, and the items it holds cut.
      const since = req.query.since == null ? null : Number(req.query.since);
      const whole = req.query.whole ? String(req.query.whole).split(",") : [];
      detach = attach(req.params.key, res, { since, from: req.query.from == null ? null : String(req.query.from), whole });
    } catch (e) {
      res.write(`event: gone\ndata: ${JSON.stringify({ error: e.message })}\n\n`);
      return res.end();
    }
    req.on("close", detach);
  });

  // The session's slash commands for the composer's "/" list (sessionHost asks the CLI once per session; the first
  // ask waits for that answer).
  router.get("/sessions/:key/commands", handle(async (req) => ({ commands: await commands(req.params.key) })));
  router.post("/sessions/:key/messages", handle((req) => { send(req.params.key, req.body?.text, { images: req.body?.images ?? [], files: req.body?.files ?? [], ide: req.body?.ide ?? null, client: req.body?.client ?? null }); return { ok: true }; }));
  router.post("/sessions/:key/asks/:id", handle((req) => { answer(req.params.key, req.params.id, req.body ?? {}); return { ok: true }; }));
  // An edit in VS Code's diff editor, in the window the owner was in last (assistant/ide.js); 409 with none connected.
  router.post("/sessions/:key/items/:id/diff", handle((req) => { showDiff(req.params.key, req.params.id); return { ok: true }; }));
  // What a round changed (assistant/sessionRounds.js; the chat's diff viewer, media/diff.js): the rounds kept, the files
  // rounds from..to changed (to left out: one round), one of them whole (file: its absolute path).
  const roundOf = (v, name) => { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw Object.assign(new Error(`${name}: a round's number`), { status: 400 }); return n; };
  router.get("/sessions/:key/rounds", handle((req) => roundList(req.params.key)));
  router.get("/sessions/:key/rounds/files", handle((req) => {
    const from = roundOf(req.query.from, "from");
    return roundFiles(req.params.key, from, req.query.to ? roundOf(req.query.to, "to") : from);
  }));
  // A round's review (assistant/roundReview.js, the session map's review mode): its changes by intent; marking one
  // understood (optional) — { to, id, ok }.
  router.get("/sessions/:key/rounds/review", handle((req) => {
    const from = roundOf(req.query.from, "from");
    return roundReview(req.params.key, from, req.query.to ? roundOf(req.query.to, "to") : from);
  }));
  router.post("/sessions/:key/rounds/review", handle((req) => setReviewed(req.params.key, roundOf(req.body?.to, "to"), req.body?.id, req.body?.ok)));
  router.get("/sessions/:key/rounds/file", handle((req) => {
    const from = roundOf(req.query.from, "from");
    if (!req.query.file) throw Object.assign(new Error("file: the file's path"), { status: 400 });
    return roundFile(req.params.key, from, req.query.to ? roundOf(req.query.to, "to") : from, String(req.query.file));
  }));
  router.post("/sessions/:key/interrupt", handle(async (req) => { await interrupt(req.params.key); return { ok: true }; }));
  // A running Bash command or sub-agent to the background, the turn going on (assistant/sessionHost.js background()):
  // { toolUseId } that call, none every foreground task; a refusal (none such, background tasks off) is a 409 the tab says.
  router.post("/sessions/:key/background", handle(async (req) => { await background(req.params.key, req.body?.toolUseId ? String(req.body.toolUseId) : undefined); return { ok: true }; }));
  // One running command or sub-agent stopped, the turn going on (stopTask); a task no longer running is a 409.
  router.post("/sessions/:key/tasks/:taskId/stop", handle(async (req) => { await stopTask(req.params.key, String(req.params.taskId)); return { ok: true }; }));
  router.post("/sessions/:key/mode", handle(async (req) => { await setMode(req.params.key, String(req.body?.mode ?? "")); return { ok: true }; }));
  router.post("/sessions/:key/effort", handle(async (req) => { await setEffort(req.params.key, String(req.body?.effort ?? "")); return { ok: true }; }));
  router.post("/sessions/:key/model", handle(async (req) => { await setModel(req.params.key, String(req.body?.model ?? "")); return { ok: true }; }));
  router.post("/sessions/:key/title", handle(async (req) => { await rename(req.params.key, req.body?.title); return { ok: true }; }));
  // What the owner pinned in the chat (assistant/sessionBookmarks.js): the list, and { id, pinned } to pin an item or take it
  // off — answered with the new list, which the session's stream carries to every tab too.
  router.get("/sessions/:key/bookmarks", handle((req) => ({ bookmarks: pinsOf(req.params.key) })));
  router.post("/sessions/:key/bookmarks", handle((req) => {
    const { id, pinned } = req.body ?? {};
    if (typeof id !== "string" || typeof pinned !== "boolean") throw Object.assign(new Error("a bookmark is { id, pinned: true or false }"), { status: 400 });
    return { bookmarks: pin(req.params.key, id, pinned) };
  }));
  // Fork from here (the chat's button on a reply): { id } of the reply — a new session with the conversation up to it,
  // answered with its meta (assistant/sessionHost.js fork).
  router.post("/sessions/:key/fork", handle(async (req) => {
    if (typeof req.body?.id !== "string") throw Object.assign(new Error("fork: { id } of a reply"), { status: 400 });
    return fork(req.params.key, req.body.id);
  }));
  // Chrome on or off (the chat's settings panel): { on } — the session started again on its transcript with it, answered
  // with its meta under the new key (assistant/sessionHost.js setChrome).
  router.post("/sessions/:key/chrome", handle(async (req) => {
    if (typeof req.body?.on !== "boolean") throw Object.assign(new Error("chrome: { on: true or false }"), { status: 400 });
    return setChrome(req.params.key, req.body.on);
  }));
  // Read aloud (the chat's button on a turn's Done line, assistant/sessionReadout.js): { id } of the turn's result —
  // answered with the spoken summary and its audio, { text, audio: base64 mp3 }.
  router.post("/sessions/:key/readout", handle(async (req) => {
    const id = req.body?.id;
    if (typeof id !== "string") throw Object.assign(new Error("read aloud: { id } of a turn's result"), { status: 400 });
    return readout(turnText(req.params.key, id));
  }));
  // The session's voice (assistant/sessionHost.js setVoice): { mode: "talk" | "hands" | null, client } — the chat that
  // speaks. What it says of an item: { id, after } → a line of JSON per sentence, { text, audio }, none when nothing is
  // (left) to say, { error } where it broke off; a caller gone stops it.
  router.post("/sessions/:key/voice", handle((req) => {
    const mode = req.body?.mode ?? null;
    setVoice(req.params.key, mode, req.body?.client ?? null);
    if (mode) { warmTalk(); warmTts(speakerOf(req.params.key)); }
    return { ok: true };
  }));
  // Who speaks a session's answers: what there is to pick, and one picked (null: as in the settings).
  router.get("/sessions/speakers", handle(() => speakers()));
  router.post("/sessions/:key/speaker", handle((req) => {
    const speaker = req.body?.speaker ?? null;
    if (speaker !== null && !speakers().voices.some((v) => v.id === speaker)) throw Object.assign(new Error(`no such voice: ${speaker}`), { status: 400 });
    setSpeaker(req.params.key, speaker);
    return { ok: true };
  }));
  router.post("/sessions/:key/talk", async (req, res) => {
    let gone = false, through = false;
    const who = `session:${req.params.key}`, stop = new AbortController();
    res.on("close", () => { gone = true; stop.abort(); if (through) floor.pass(who); else floor.leave(who); }); // cut off by the owner, or through
    try {
      if (typeof req.body?.id !== "string") throw Object.assign(new Error("talk: { id } of an item"), { status: 400 });
      const { key } = req.params, { id, after = null } = req.body, opts = { onText: (t) => handsFree.saying(key, t), speaker: speakerOf(key) };
      speaking(key, id);
      const parts = saidAsWritten(key, id) ? asWritten(writtenOf(key, id), opts) : talk(spokenOf(key, id, after), opts);
      res.set("Content-Type", "application/x-ndjson");
      // One voice at a time (assistant/floor.js): the chat says that it waits.
      if (!floor.free(who)) res.write(`${JSON.stringify({ waits: true })}\n`);
      await floor.take(who, { signal: stop.signal });
      for await (const part of parts) {
        if (gone) return;
        if (part.audio) floor.sounds(who, playMs(Buffer.from(part.audio, "base64")));
        res.write(`${JSON.stringify(part)}\n`);
      }
    } catch (e) {
      if (!res.headersSent && e.status) { res.status(e.status).json({ error: e.message }); return; }
      res.write(`${JSON.stringify({ error: e.message })}\n`);
    }
    through = true;
    res.end();
  });
  // Hands-free (assistant/handsFree.js): the page's microphone — opened with { id, client }, then its audio piece by piece,
  // each answered with what was heard.
  router.post("/sessions/:key/listen", handle(async (req) => {
    if (typeof req.body?.id !== "string") throw Object.assign(new Error("listen: { id } of the microphone"), { status: 400 });
    return handsFree.open(req.params.key, { id: req.body.id, client: req.body.client ?? null });
  }));
  router.post("/sessions/:key/listen/:id", express.raw({ type: "application/octet-stream", limit: "2mb" }), handle((req) => {
    if (!Buffer.isBuffer(req.body)) throw Object.assign(new Error("listen: 16 kHz 16-bit mono audio as application/octet-stream"), { status: 400 });
    const heard = handsFree.push(req.params.key, req.params.id, req.body, { speaking: req.query.speaking === "1" });
    // The owner talks: nobody begins to speak over it.
    const who = `owner:${req.params.key}`, last = heard.events?.findLast((e) => e.type !== "maybe" && e.type !== "echo")?.type;
    if (handsFree.talking(req.params.key)) floor.owner(who, OWNER_TALKS_MS); else if (last) floor.leave(who);
    return heard;
  }));
  // Whose voice hands-free hears (assistant/ownerVoice.js): its state; the model's download; the owner talking for half a
  // minute, as audio like the microphone's; the filter on or off; their voice forgotten.
  router.get("/owner-voice", handle(() => ownerVoice().state()));
  router.post("/owner-voice/model", handle(() => { ownerVoice().model.download().catch(() => { /* the status keeps the error */ }); return ownerVoice().state(); }));
  router.post("/owner-voice/learn", express.raw({ type: "application/octet-stream", limit: "4mb" }), handle((req) => {
    if (!Buffer.isBuffer(req.body) || !/^[a-z]{2,20}$/.test(req.query.device ?? "")) throw Object.assign(new Error("learn: ?device= and 16 kHz 16-bit mono audio as application/octet-stream"), { status: 400 });
    return ownerVoice().learn(Float32Array.from({ length: req.body.length >> 1 }, (_, i) => req.body.readInt16LE(i * 2) / 32768), req.query.device);
  }));
  router.post("/owner-voice", handle((req) => {
    if (typeof req.body?.on !== "boolean") throw Object.assign(new Error("owner-voice: { on }"), { status: 400 });
    return ownerVoice().set(req.body.on);
  }));
  router.delete("/owner-voice", handle(() => ownerVoice().forget()));
  router.delete("/sessions/:key/listen/:id", handle((req) => { handsFree.close(req.params.id); return { ok: true }; }));
  // The assistant beside a session (assistant/sessionAside.js, the chat's ✦ pane): its timeline and conversation; a
  // question about the session (its answer may put a note into it); a note the owner sends into it. Each answered with
  // the pane's whole state.
  router.get("/sessions/:key/aside", handle((req) => aside.state(req.params.key)));
  router.post("/sessions/:key/aside/ask", handle((req) => aside.ask(req.params.key, req.body?.question, { quote: req.body?.quote })));
  router.post("/sessions/:key/aside/tell", handle((req) => aside.tell(req.params.key, req.body?.text)));
  // A round's map (assistant/sessionMap.js, the round viewer's first view): its areas and how they connect — asked every
  // few seconds while the view shows those rounds (?from&to), which is what keeps it up; drawn again from nothing.
  router.get("/sessions/:key/map", handle((req) => sessionMap.state(req.params.key, { from: req.query.from, to: req.query.to })));
  router.post("/sessions/:key/map/redraw", handle((req) => sessionMap.redraw(req.params.key, { from: req.body?.from, to: req.body?.to })));
  // A round drawn (the chat's Draw on a turn's Done line, assistant/roundSketch.js): { id } of an item of the round —
  // answered with its number, its prompt's id and the picture now kept with it. The owner pressed it: never held by
  // the background budget.
  router.post("/sessions/:key/rounds/sketch", handle((req) => drawRound({ key: req.params.key, id: req.body?.id }, {
    host: { roundAt, roundStory, setRoundSketch },
    llm: async (args) => { const { callBrainLlm } = await import("../brain/llm.js"); return forOwner(() => callBrainLlm({ ...args, interactive: true })); },
    model: () => getConfig().sessions?.sketchModel || chatModel(),
  })));

  // Dictation for the composer (assistant/dictation.js): Kepler records, the live transcription writes as the owner speaks —
  // the live text over SSE, the settled transcript as the stop's answer.
  router.post("/dictation", handle((req, res) => {
    const gone = new AbortController();
    res.on("close", () => { if (!res.writableFinished) gone.abort(); });
    return startDictation({ signal: gone.signal });
  }));
  router.get("/dictation/stream", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.flushHeaders?.();
    req.on("close", attachDictation(res));
  });
  router.post("/dictation/stop", handle(() => stopDictation()));
  router.delete("/dictation", handle(() => cancelDictation()));
  // The same in the phone app, whose microphone is its own: the sound as it comes, each piece answered with the text so far.
  router.post("/dictation/page", handle(() => pageDictation.start()));
  router.post("/dictation/page/:id", express.raw({ type: "application/octet-stream", limit: "2mb" }), handle((req) => {
    if (!Buffer.isBuffer(req.body)) throw Object.assign(new Error("dictation: 16 kHz 16-bit mono audio as application/octet-stream"), { status: 400 });
    return pageDictation.audio(req.params.id, req.body);
  }));
  router.post("/dictation/page/:id/stop", handle((req) => pageDictation.stop(req.params.id)));
  router.delete("/dictation/page/:id", handle((req) => pageDictation.cancel(req.params.id)));
  router.delete("/sessions/:key", handle((req) => { if (list().some((s) => s.owner && s.key === req.params.key)) throw stays(); close(req.params.key); return { ok: true }; }));

  return router;
}
