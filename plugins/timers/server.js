// Timers the assistant sets itself (lib.js has the rules): kept in timers_entries, looked at every 30 seconds; one that
// rings runs a turn in the owner's thread with all the assistant's tools, does the task it gave itself and tells the
// owner in a sentence (ctx.notify: spoken at the PC, pushed to the phone when away, quiet in the mute window).

import { randomBytes } from "node:crypto";
import { z } from "zod";
import { timerOf, nextOf, missedTooLong, MAX_ACTIVE } from "./lib.js";

const SCHEMA = `CREATE TABLE IF NOT EXISTS timers_entries (
  id TEXT PRIMARY KEY,
  task TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  every_ms INTEGER,
  until_at INTEGER,
  runs_left INTEGER,
  created_at INTEGER NOT NULL,
  last_run_at INTEGER,
  last_result TEXT
)`;
const NOTHING = /^\s*NOTHING\b/i;
// A ring does its task alone, in one turn: more steps than a chat answer's (config maxTurns, 10 by default).
const RING_TURNS = 30;
const PHRASES = {
  en: { unfinished: "My timer could not finish its task: {task}" },
  de: { unfinished: "Mein Timer konnte seine Aufgabe nicht zu Ende bringen: {task}" },
};

// deps: the tests' stand-ins for a turn (ask) and the thread (remember); Kepler passes none.
export default async function activate(ctx, deps = {}) {
  await ctx.migrate(1, SCHEMA);
  const db = await ctx.db();
  const { phrase } = await ctx.import("core/i18n.js");
  const rowOf = (r) => ({ id: r.id, task: r.task, dueAt: r.due_at, everyMs: r.every_ms, untilAt: r.until_at, runsLeft: r.runs_left, createdAt: r.created_at, lastRunAt: r.last_run_at, lastResult: r.last_result });
  const all = () => db.prepare("SELECT * FROM timers_entries ORDER BY due_at").all().map(rowOf);
  const save = (t) => db.prepare("UPDATE timers_entries SET due_at = ?, runs_left = ?, last_run_at = ?, last_result = ? WHERE id = ?").run(t.dueAt, t.runsLeft, t.lastRunAt ?? null, t.lastResult ?? null, t.id);
  const drop = (id) => db.prepare("DELETE FROM timers_entries WHERE id = ?").run(id).changes;

  const when = (t, opts = {}) => new Intl.DateTimeFormat("de-DE", { timeZone: ctx.identity.timezone(), weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", ...opts }).format(new Date(t));
  const describe = (t) => `${t.id} · next ${when(t.dueAt)}${t.everyMs ? ` · every ${Math.round(t.everyMs / 60_000)} min${t.untilAt ? ` until ${when(t.untilAt)}` : ""}${t.runsLeft ? ` · ${t.runsLeft} more` : ""}` : ""} · ${t.task}`;

  ctx.tool({
    name: "timerSet",
    description: "Sets yourself a timer, to wake up later and do something: at a time, in some minutes, or every some minutes until a time "
      + "or for a number of times. Write the task as an instruction to yourself, with what you need to know then (what to look at, what to "
      + "do, what to tell the owner). When it rings you run a turn of your own with all your tools and tell the owner in a sentence. Use it "
      + "whenever the owner asks you to look again later, keep watching something, or remind them — and when you yourself want to check back. "
      + "Not to check on a session's work you gave, answered or set going yourself: its end is reported to the owner on its own (jobsOverview).",
    schema: {
      task: z.string().min(3).max(1000).describe("what to do when it rings, as an instruction to yourself"),
      at: z.string().optional().describe("when it rings, ISO 8601 with its offset"),
      inMinutes: z.number().positive().optional().describe("or: in this many minutes"),
      every: z.number().optional().describe("repeat every this many minutes (at least 5); needs until or times"),
      until: z.string().optional().describe("the last ring at or before this time, ISO 8601 with its offset"),
      times: z.number().int().optional().describe("or: ring this many times"),
    },
    outward: true,
    ownerOnly: true,
    handler: async (args) => {
      const now = Date.now();
      const t = timerOf(args, now);
      if (all().length >= MAX_ACTIVE) throw new Error(`at most ${MAX_ACTIVE} timers at a time: cancel one first (timerList)`);
      const id = `t${randomBytes(3).toString("hex")}`;
      db.prepare("INSERT INTO timers_entries (id, task, due_at, every_ms, until_at, runs_left, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(id, t.task, t.dueAt, t.everyMs, t.untilAt, t.runsLeft, now);
      return `Timer set: ${describe({ ...t, id })}`;
    },
  });

  ctx.tool({
    name: "timerList",
    description: "Your timers: when each rings next, how often, and its task.",
    schema: {},
    ownerOnly: true,
    handler: async () => { const ts = all(); return ts.length ? ts.map(describe).join("\n") : "No timers set."; },
  });

  ctx.tool({
    name: "timerCancel",
    description: "Cancels one of your timers by its id (timerList), when the owner says so or it is no longer needed.",
    schema: { id: z.string() },
    outward: true,
    ownerOnly: true,
    handler: async ({ id }) => { if (!drop(id)) throw new Error(`no timer ${id}`); return `Timer ${id} cancelled.`; },
  });

  // The timers set, in the owner's turns: what the assistant has planned for itself.
  ctx.chatContext(() => {
    const ts = all();
    return ts.length ? `Your timers (timerList, timerCancel):\n${ts.map((t) => `- ${describe(t)}`).join("\n")}` : null;
  });

  // One ring: a turn of its own in the owner's thread, its answer told to the owner unless it is NOTHING.
  async function ring(t) {
    const ask = deps.ask ?? (async (prompt, c) => (await import("../../assistant/chatAgent.js")).askKepler(prompt, c));
    const { appendChatMemory, DASHBOARD_CHAT } = deps.remember ? { appendChatMemory: deps.remember, DASHBOARD_CHAT: "dashboard:owner" } : await import("../../assistant/memory.js");
    const owner = ctx.identity.ownerFirstName();
    const prompt = `/quick [Your own timer ${t.id}, set ${when(t.createdAt)}${t.everyMs ? `, every ${Math.round(t.everyMs / 60_000)} min` : ""}. It is ${when(Date.now())}.]\n`
      + `The task you gave yourself: ${t.task}\n\n${owner} did not write this: you woke yourself. Do the task now with your tools. Then answer in one or two `
      + `short sentences what you did or what ${owner} should know — that answer is spoken or pushed to ${owner}. If there is nothing worth telling, answer only NOTHING.`;
    const { text, stopReason } = await ask(prompt, { chatId: DASHBOARD_CHAT, senderName: ctx.identity.ownerName(), interactive: true, maxTurns: RING_TURNS });
    // Cut off by its budget, the turn's last words are a half sentence ("One moment, I'll check …", 2026-12-21): the
    // owner hears that the task was not done, not that.
    if (stopReason === "max-turns") {
      const notice = phrase(PHRASES, "unfinished", { task: t.task });
      appendChatMemory(DASHBOARD_CHAT, { question: `⏰ ${t.task}`, reply: notice, sender: ctx.identity.assistantName() });
      await ctx.notify({ text: notice, severity: "high" });
      return `unfinished: cut off after ${RING_TURNS} steps`;
    }
    const said = (text ?? "").trim();
    if (said && !NOTHING.test(said)) {
      appendChatMemory(DASHBOARD_CHAT, { question: `⏰ ${t.task}`, reply: said, sender: ctx.identity.assistantName() });
      await ctx.notify({ text: said, severity: "high" });
    }
    return said || "NOTHING";
  }

  let ringing = false;
  ctx.task({
    name: "clock",
    every: 30,
    delay: 20,
    run: async () => {
      if (ringing) return;
      ringing = true;
      try {
        for (const t of all()) {
          const now = Date.now();
          if (t.dueAt > now) break;
          // The list was read before the rings: one cancelled while an earlier timer's turn ran is gone.
          if (!db.prepare("SELECT 1 FROM timers_entries WHERE id = ?").get(t.id)) continue;
          if (missedTooLong(t, now)) {
            ctx.log.warn(`timer ${t.id} rang ${Math.round((now - t.dueAt) / 60_000)} min ago while Kepler was down: skipped`);
            const next = nextOf(t, now);
            if (next) save({ ...next, lastResult: "skipped: Kepler was down" }); else drop(t.id);
            continue;
          }
          let result;
          try { result = await ring(t); } catch (e) {
            result = `failed: ${e.message}`;
            ctx.log.error(`timer ${t.id} failed: ${e.message}`);
            await ctx.notify({ text: `A timer of mine failed (${t.task.slice(0, 80)}): ${e.message}`, severity: "med" }).catch(() => {});
          }
          const next = nextOf(t, Date.now());
          if (next) save({ ...next, lastRunAt: Date.now(), lastResult: result.slice(0, 500) }); else drop(t.id);
        }
      } finally {
        ringing = false;
      }
    },
  });
}
