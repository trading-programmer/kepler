// assistant/tools/sessions.js — the sessions of the owner's orbit, driven by Kepler for them (assistant/operator.js): a task into
// one, what one does, an answer to its question, a stop.

import { z } from "zod";

const clip = (x, n) => { const t = String(x ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// A running session by its key or a piece of its name.
async function findSession(session) {
  const { overview } = await import("../sessionHost.js");
  const n = String(session ?? "").trim().toLowerCase();
  const live = overview().filter((x) => x.status !== "ended");
  const hits = live.filter((x) => x.key === session || (x.title && x.title.toLowerCase().includes(n)));
  if (!hits.length) throw new Error(`no running session named "${session}" — running: ${live.map((x) => x.title ?? x.key).join("; ") || "none"}`);
  if (hits.length > 1) throw new Error(`several sessions match "${session}": ${hits.map((x) => x.title).join("; ")} — say which`);
  return hits[0];
}

export default [
  {
    name: 'sessionsOverview',
    fastLane: true,
    description: "The Claude Code sessions in the owner's orbit that you run: each one's name, repository, state (working, waiting on a question, idle), what it does or asks now, the tasks you drive in them for the owner, and the ones asleep since a restart. Use it when the owner asks what their sessions are doing, or before giving one a task when it is unclear which.",
    schema: {},
    jsonSchema: {},
    required: [],
    handler: async () => {
      const { overview, dormant } = await import('../sessionHost.js');
      const { jobOf } = await import('../operator.js');
      const live = overview().filter((x) => x.status !== 'ended');
      const line = (x) => {
        const job = jobOf(x.key);
        return `- ${x.title ?? '(unnamed)'} — ${x.repo ?? x.cwd} · ${x.status}${job ? ` · Kepler drives it: "${job.title}"` : ''}${x.ask ? ` · ASKS: ${x.ask.question}` : x.tail ? ` · ${clip(x.tail, 160)}` : ''}`;
      };
      const asleep = dormant().map((k) => `- ${k.title ?? k.sessionId} — ${k.repo ?? k.cwd}`);
      return [
        live.length ? `Running:\n${live.map(line).join('\n')}` : 'No session runs.',
        asleep.length ? `Asleep (woken when given a task):\n${asleep.join('\n')}` : null,
      ].filter(Boolean).join('\n\n');
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'sessionAssign',
    description: "Have one of the owner's Claude Code sessions do a task, driven by you for them: you give it the task, answer its questions when you are sure what the owner would say (the owner gets a card on their phone otherwise) and tell the owner when it is done. Use it when the owner tells you to get something done in a repository or one of their sessions: 'build X in your own repo', 'do Y in web-app' (the repo, or a session named after it), 'tell the backend session to …'. Name the session (a piece of its name) or the repository: the named session takes it when it is free or asleep; for a repository a new session starts there (Bypass mode) — never one of the owner's sessions that merely sits idle there, and never yourself. A busy session never takes it. The session will not push, merge or deploy unless the task says so. Only when the owner asks for the work to be done, not for an idea they muse about.",
    schema: {
      task: z.string().describe("The task in the owner's words, self-contained: what, where, done when …"),
      title: z.string().describe("The task in a few words"),
      session: z.string().optional().describe("A piece of the session's name, e.g. 'billing main'"),
      repo: z.string().optional().describe("The repository, e.g. 'billing-service', 'web-app'"),
    },
    jsonSchema: {
      task: { type: 'string' },
      title: { type: 'string' },
      session: { type: 'string' },
      repo: { type: 'string' },
    },
    required: ['task', 'title'],
    handler: async ({ task, title, session, repo }) => {
      const { assign } = await import('../operator.js');
      try {
        const r = await assign({ task, title, session: session ?? null, repo: repo ?? null });
        const how = r.how === 'new' ? 'a new session' : r.how === 'woken' ? 'woken from its sleep' : 'it was free';
        return `"${title}" is with ${r.session} (${r.repo}; ${how}). Its questions are answered where the answer is sure, the owner gets a card otherwise, and a report when it is done.`;
      } catch (e) {
        return `Not given: ${e.message}`;
      }
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'sessionRead',
    fastLane: true,
    description: "What one of the owner's orbit sessions is doing or did last: its state, its open question with the options, the tool it runs, its last words. Use it when the owner asks how a session or a task you drive is getting on ('what is the web-app session doing?', 'is the backend session done?').",
    schema: { session: z.string().describe("A piece of the session's name") },
    jsonSchema: { session: { type: 'string' } },
    required: ['session'],
    handler: async ({ session }) => {
      const { itemsAfter, asksOf } = await import('../sessionHost.js');
      const { jobOf } = await import('../operator.js');
      try {
        const s = await findSession(session);
        const items = itemsAfter(s.key, null);
        const said = items.filter((i) => i.kind === 'text' && i.text).slice(-2).map((i) => clip(i.text, 1200));
        const tool = items.filter((i) => i.kind === 'tool').at(-1);
        const asks = asksOf(s.key).map((a) => a.tool === 'AskUserQuestion'
          ? (a.input?.questions ?? []).map((q) => `${q.question}${q.options?.length ? ` — ${q.options.map((o, i) => `${i + 1}) ${o.label}`).join(' ')}` : ''}`).join('\n')
          : `may it run ${a.tool}? ${clip(a.title || a.input?.command || JSON.stringify(a.input ?? {}), 200)}`);
        const job = jobOf(s.key);
        return [
          `${s.title ?? s.key} (${s.repo ?? s.cwd}) is ${s.status}${job ? `, driven for the owner: "${job.title}" since ${job.startedAt}` : ''}.`,
          asks.length ? `It asks:\n${asks.join('\n')}` : null,
          s.status === 'working' && tool ? `Now: ${tool.name} ${clip(tool.input?.description || tool.input?.command || tool.input?.file_path || '', 160)}` : null,
          said.length ? `Its last words:\n${said.join('\n---\n')}` : null,
        ].filter(Boolean).join('\n\n');
      } catch (e) {
        return `Not read: ${e.message}`;
      }
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'sessionAnswer',
    description: "Answer the open question of one of the owner's orbit sessions on their behalf — when they answer it in chat or by voice ('tell web-app: option 2', 'the backend should take the first one', 'allow it'). An option by its number or name, or their own words; for a tool that asks to run: allow, or deny with their reason.",
    schema: {
      session: z.string().describe("A piece of the session's name"),
      answer: z.string().describe("Option number ('2'), an option's name, 'allow' / 'deny …', or the owner's words"),
    },
    jsonSchema: { session: { type: 'string' }, answer: { type: 'string' } },
    required: ['session', 'answer'],
    handler: async ({ session, answer: text }) => {
      const { asksOf, answer } = await import('../sessionHost.js');
      const { answerFrom } = await import('../operator.js');
      const { pickAnswer } = await import('../deck.js');
      try {
        const s = await findSession(session);
        const open = asksOf(s.key);
        if (!open.length) return `${s.title} asks nothing now.`;
        // The oldest first: it is the one the session waits on.
        const a = open[0];
        const r = answerFrom(a, text, pickAnswer);
        answer(s.key, a.id, r);
        const said = r.answers ? Object.values(r.answers).join('; ') : r.allow ? 'allowed' : `denied: ${r.message}`;
        return `Answered ${s.title}: ${said}.${open.length > 1 ? ` It has ${open.length - 1} more question(s) open.` : ''}`;
      } catch (e) {
        return `Not answered: ${e.message}`;
      }
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'sessionStop',
    description: "Stop what one of the owner's orbit sessions is doing now (its turn is interrupted, the session stays and takes the next task). Use it when the owner says to stop or cancel a session's work ('stop web-app', 'cancel that').",
    schema: { session: z.string().describe("A piece of the session's name") },
    jsonSchema: { session: { type: 'string' } },
    required: ['session'],
    handler: async ({ session }) => {
      const { interrupt } = await import('../sessionHost.js');
      try {
        const s = await findSession(session);
        if (s.status !== 'working' && s.status !== 'waiting') return `${s.title} is ${s.status}, nothing to stop.`;
        await interrupt(s.key);
        return `Stopped ${s.title}.`;
      } catch (e) {
        return `Not stopped: ${e.message}`;
      }
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
];
