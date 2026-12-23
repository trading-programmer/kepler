// Own time: an evening the assistant has for itself. No task, nothing to deliver: it reads the owner's conversations in
// their wording, its own logs and source, looks at Kepler with its own eyes, and keeps a notebook that is all it
// remembers of it. In the morning it brings something up, the way a colleague would — or nothing. There are no rules on
// what to look for; the limits are on what it can do: a room of its own with copies in it (lib/gather.mjs), a notebook
// to write in, pictures to look at. Begins at its hour or on the owner's click.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { SCHEMA, createStore, pressesOf } from "./lib/store.js";
import { eveningDue, minutesOf, nextAt } from "./lib/when.js";
import { promptOf, spend } from "./lib/evening.js";
import { createLook, LOOK_ABOUT, LOOK_SCHEMA } from "./lib/eyes.js";

const HERE = path.dirname(fileURLToPath(import.meta.url)), KEPLER = path.resolve(HERE, "..", "..");
const GATHER_MS = 5 * 60_000, LONGEST_MS = 25 * 60_000;
const TELL_WITHIN_MS = 36 * 3_600_000; // a morning Kepler was off: told at the next start, not days later
const COPIES = ["conversations", "traces", "kepler", "job.json"];
const TRACES = ["your chat with them", "what you said unasked", "facts you learned", "meeting notes", "the runs and model calls"];

// The gathering as a process of its own, behind everything else on the PC.
function gatherApart(jobFile, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(HERE, "lib", "gather.mjs"), jobFile], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: GATHER_MS, signal });
    if (child.pid) try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* it ended already */ }
    let out = "", err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`gathering the room ended with ${code ?? "a timeout"}: ${err.trim().split("\n").slice(-2).join(" ")}`))));
  });
}

export default async function activate(ctx, deps = {}) {
  await ctx.migrate(1, SCHEMA);
  const db = await ctx.db(), store = createStore(db);
  const { DATA_DIR } = await ctx.import("core/firstRun.js");
  const home = deps.home ?? path.join(DATA_DIR, "own-time"), room = path.join(home, "room"), book = path.join(room, "notebook");
  const settings = () => ctx.settings(), tz = () => ctx.identity.timezone();
  const { ownerFirstName, assistantName, languageName } = ctx.identity;

  let current = null; // { id, trigger, startedAt, phase: gathering | looking, steps, abort }

  // ── the notebook ──
  const pages = () => (fs.existsSync(book) ? fs.readdirSync(book, { withFileTypes: true }) : []).filter((e) => e.isFile())
    .map((e) => { const f = path.join(book, e.name); return { name: e.name, at: fs.statSync(f).mtime.toISOString(), text: fs.readFileSync(f, "utf8") }; })
    .sort((a, b) => b.at.localeCompare(a.at));
  const tidy = () => { for (const c of COPIES) fs.rmSync(path.join(room, c), { recursive: true, force: true }); };

  // ── what the station shows ──
  function state() {
    const s = settings();
    return {
      assistant: assistantName(), owner: ownerFirstName(),
      now: current && { id: current.id, trigger: current.trigger, startedAt: current.startedAt, phase: current.phase, steps: current.steps.slice(-60) },
      settings: { evenings: s.evenings !== false, time: s.time, tellAt: s.tellAt, days: s.days, eyes: s.eyes !== false, presses: s.presses !== false },
      runs: store.list().map(({ steps, ...r }) => ({ ...r, looks: steps.length })),
      pages: pages().map(({ text, ...p }) => ({ ...p, size: text.length })),
      presses: store.pressCount(),
    };
  }
  const changed = () => ctx.orbit.broadcast("changed", {}).catch((e) => ctx.log.warn(`broadcast: ${e.message}`));

  // ── telling ──
  // Into the owner's thread, where the assistant knows it when they answer, on the phone, and spoken at the PC.
  async function tell(id, said) {
    store.told(id);
    if (deps.tell) return deps.tell(said);
    const [{ appendChatMemory, DASHBOARD_CHAT }, { pushDone }, { getConfig }] = await Promise.all([ctx.import("assistant/memory.js"), ctx.import("assistant/proactiveDispatcher.js"), ctx.import("core/config.js")]);
    appendChatMemory(DASHBOARD_CHAT, { reply: said, via: "notice" });
    await pushDone({ message: said, severity: "high", sources: ["own-time"], triggerSource: "plugin:own-time", cfg: getConfig() });
  }

  // ── an evening ──
  async function gather(signal) {
    const [{ getChatMemory, DASHBOARD_CHAT }, { scopeAllowed, projectSlug }] = await Promise.all([ctx.import("assistant/memory.js"), ctx.import("brain/modules/memorySync/scanner.js")]);
    const projectsDir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
    // The same projects Kepler may learn from (workspace.memoryScopes), its own background calls left out.
    const mine = projectSlug(DATA_DIR).toLowerCase();
    const projects = (fs.existsSync(projectsDir) ? fs.readdirSync(projectsDir, { withFileTypes: true }) : [])
      .filter((d) => d.isDirectory() && !d.name.toLowerCase().startsWith(mine) && scopeAllowed(`project:${d.name}`)).map((d) => d.name);
    const now = Date.now(), days = Math.min(30, Math.max(1, Number(settings().days) || 7));
    const job = path.join(room, "job.json");
    fs.mkdirSync(room, { recursive: true });
    fs.writeFileSync(job, JSON.stringify({
      room, from: new Date(now - days * 86_400_000).toISOString(), to: new Date(now).toISOString(), tz: tz(), owner: ownerFirstName(), assistant: assistantName(),
      projectsDir, projects, dbFile: path.join(DATA_DIR, "kepler.db"), logsDir: path.join(KEPLER, "logs"), codeRoot: KEPLER,
      chat: getChatMemory(DASHBOARD_CHAT).map(({ ts, question, reply }) => ({ ts, question, reply })),
    }));
    return gatherApart(job, signal);
  }

  async function eyes() {
    const [{ createSdkMcpServer, tool }, { shootPage }, host] = await Promise.all([import("@anthropic-ai/claude-agent-sdk"), ctx.import("assistant/pageShot.js"), ctx.import("assistant/sessionHost.js")]);
    const look = createLook({ base: `http://127.0.0.1:${Number(process.env.PORT || 8081)}`, shoot: shootPage,
      sessions: () => host.list().filter((s) => s.status !== "ended").map((s) => ({ key: s.key, title: s.title })) });
    return createSdkMcpServer({ name: "eyes", version: "1.0.0", tools: [tool("look", LOOK_ABOUT, LOOK_SCHEMA, look)] });
  }

  async function think(run) {
    const [{ deepModel, claudeEnv }, { recordUsage }] = await Promise.all([ctx.import("core/llm.js"), ctx.import("core/usage.js")]);
    const model = settings().model || deepModel();
    if (model.startsWith("copilot:")) throw new Error("its own time needs a Claude model (Settings › Plugins › Own time)");
    const see = settings().eyes !== false;
    const system = promptOf({ assistant: assistantName(), owner: ownerFirstName(), language: languageName(), first: !pages().length, eyes: see,
      files: settings().presses !== false ? [...TRACES, "what they pressed in Kepler"] : TRACES,
      when: new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeStyle: "short", timeZone: tz() }).format(Date.now()) });
    const { query } = await import("@anthropic-ai/claude-agent-sdk");
    const t0 = Date.now(), use = (result) => { if (result) recordUsage({ caller: "plugin:own-time", model, resultEvent: result, durationMs: Date.now() - t0, interactive: run.trigger === "now" }); };
    try {
      const r = await spend({ query, room, model, system, env: claudeEnv({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" }), eyes: see ? await eyes() : null, signal: run.abort.signal, onStep: (steps) => { run.steps = steps; changed(); } });
      use(r.result);
      return r;
    } catch (e) { use(e.result); throw e; }
  }

  async function evening(trigger) {
    if (current) throw new Error(`${assistantName()} is at it already`);
    const run = current = { id: store.start({ trigger, model: settings().model || null }), trigger, startedAt: new Date().toISOString(), phase: "gathering", steps: [], abort: new AbortController(), stopped: false };
    const limit = setTimeout(() => run.abort.abort(), LONGEST_MS);
    changed();
    try {
      const lies = await (deps.gather ?? gather)(run.abort.signal);
      run.phase = "looking";
      changed();
      const { said, steps } = await (deps.think ?? think)(run);
      if (run.abort.signal.aborted) throw new Error("stopped");
      store.end(run.id, { state: "done", steps, said });
      ctx.log.info(`${trigger === "now" ? "its own time" : "the evening"} is over: ${steps.length} looks at ${lies?.conversations ?? "?"} conversations, ${said ? "something to bring up" : "nothing to bring up"}`);
      // On a click the owner is waiting; after an evening it keeps for the morning.
      if (said && trigger === "now") await tell(run.id, said);
    } catch (e) {
      const error = run.stopped ? null : run.abort.signal.aborted ? `ended after ${LONGEST_MS / 60_000} minutes` : e.message;
      store.end(run.id, { state: run.stopped ? "stopped" : "failed", steps: run.steps, error });
      if (error) ctx.log.warn(`its own time failed: ${error}`);
    } finally {
      clearTimeout(limit);
      try { tidy(); } catch (e) { ctx.log.warn(`the room was not cleared: ${e.message}`); }
      current = null;
      changed();
    }
  }
  const begin = (trigger) => { const done = evening(trigger); done.catch((e) => ctx.log.warn(e.message)); return done; };

  // The evening waits while background work is held (requiresClaude); the morning needs no model.
  ctx.task({
    name: "evening", every: 60, delay: 90, requiresClaude: true,
    run: async () => {
      const s = settings();
      if (current || s.evenings === false || !eveningDue({ time: s.time, now: Date.now(), tz: tz(), last: store.lastEvening()?.startedAt })) return;
      await evening("evening");
    },
  });
  ctx.task({
    name: "morning", every: 60, delay: 60,
    run: async () => {
      for (const r of store.untold()) {
        const ended = Date.parse(r.endedAt), now = Date.now();
        if (now > ended + TELL_WITHIN_MS) store.told(r.id); // it keeps in the station
        else if (now >= nextAt({ time: settings().tellAt, from: ended, tz: tz() })) await tell(r.id, r.said);
      }
    },
  });
  ctx.onStart(() => {
    if (store.cutOff()) ctx.log.warn("its own time was cut off by Kepler's last end");
    tidy();
  });
  ctx.onStop(() => { if (current) current.abort.abort(); });

  // ── the orbit ──
  ctx.orbit.on("state", () => state());
  ctx.orbit.on("run", (d) => { const r = store.get(Number(d?.id)); if (!r) throw new Error("that evening is gone"); return r; });
  ctx.orbit.on("notebook", () => ({ pages: pages() }));
  ctx.orbit.on("start", () => { if (current) throw new Error(`${assistantName()} is at it already`); begin("now"); return state(); });
  ctx.orbit.on("stop", () => { if (current) { current.stopped = true; current.abort.abort(); } return state(); });
  ctx.orbit.on("save", (d) => {
    const patch = {};
    for (const k of ["evenings", "eyes", "presses"]) if (typeof d?.[k] === "boolean") patch[k] = d[k];
    for (const k of ["time", "tellAt"]) if (d?.[k] !== undefined) { if (minutesOf(d[k]) === null) throw new Error(`"${d[k]}" is no time like 21:30`); patch[k] = d[k]; }
    if (Object.keys(patch).length) ctx.saveSettings(patch);
    changed();
    return state();
  });
  ctx.orbit.on("forget", (d) => {
    if (d?.what === "notebook") { if (current) throw new Error("not while it writes in it"); fs.rmSync(book, { recursive: true, force: true }); }
    else if (d?.what === "presses") store.forgetPresses();
    else if (d?.what === "run") { if (!store.remove(Number(d.id))) throw new Error("that evening is gone, or still going on"); }
    else throw new Error("forget what?");
    changed();
    return state();
  });
  ctx.orbit.on("pressed", (d) => ({ kept: settings().presses === false ? 0 : store.pressed(pressesOf(d)) }));

  // ── in the conversation: what it thought about is in the notebook, and the owner may ask for it or send it off ──
  ctx.tool({
    name: "ownTime",
    description: `Your own time: evenings you spend without a task, reading and looking around, with a notebook of your own. action "notebook": your latest pages — read them when ${ownerFirstName()} answers something you brought up from there, or asks what is on your mind. action "start": begin now, only when ${ownerFirstName()} says so; you then speak up yourself when something caught you.`,
    schema: { action: z.enum(["notebook", "start"]) },
    outward: true,
    ownerOnly: true,
    handler: async ({ action }) => {
      if (action === "start") { if (current) return "You are at it already."; begin("now"); return "It has begun; it takes a few minutes."; }
      const ps = pages();
      return ps.length ? ps.slice(0, 3).map((p) => `# ${p.name}\n${p.text}`).join("\n\n").slice(0, 24_000) : "Your notebook is empty.";
    },
  });

  return { evening, state };
}
