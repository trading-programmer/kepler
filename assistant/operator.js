// assistant/operator.js — the assistant drives a session for the owner ("build X in your own repo / in web-app" — by
// voice, from the phone or in chat — and it goes into that session and works it as the owner would): it gives it the
// task, watches it, answers its questions when it is sure what the owner would say (a card to the owner otherwise, on
// the phone too) and tells the owner when the turn is done.
//
// The session: the one named — free (idle, no task of Kepler's on it), or kept asleep and woken — else a new one in the
// repository, in Bypass (as the owner's own sessions run). Never one that merely sits idle in the repository: that is a
// session the owner works in (2026-12-05: a spoken test task landed in the owner's own session, "the latest idle there"),
// and never the owner's assistant session (assistant/ownerSession.js). A busy one is never taken: it is the owner's, or
// another task's. A task holds no state over a restart of Kepler: the restart ends its session
// too, and the owner gives it again.

import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../core/firstRun.js";
import { getConfig } from "../core/config.js";
import * as sessionHost from "./sessionHost.js";
import { createCard, bindCard, dropSession, pickAnswer, setCardHandler } from "./deck.js";
import { resolveRepo } from "../git/repoRegistry.js";
import { assistantName, ownerFirstName, languageName } from "../core/identity.js";
import { phrase } from "../core/i18n.js";
import { chatModel, fastModel } from "../core/llm.js";
import { forOwner } from "./claudeReserve.js";

// What the operator tells the owner itself, in the owner's language.
const PHRASES = {
  en: {
    question: "Question from {session}: {question}{options}", done: "{what} is done.", interrupted: "{what} was interrupted ({why}).",
    ended: "{what} ended before it was done.", titled: "“{title}”", sessionWith: "{session} with “{title}”",
    noSummary: "The summary did not come about ({error}).",
  },
  de: {
    question: "Frage von {session}: {question}{options}", done: "{what} ist fertig.", interrupted: "{what} wurde abgebrochen ({why}).",
    ended: "{what} endete, bevor es fertig war.", titled: "„{title}“", sessionWith: "{session} mit „{title}“",
    noSummary: "Die Zusammenfassung kam nicht zustande ({error}).",
  },
};

const CONTEXT_CHARS = 6000;
// The line on what a session may not do on its own: a task's and a note's (assistant/sessionAside.js).
export const NOTHING_IRREVERSIBLE = "Do not push, merge, deploy, release or apply infrastructure, and do nothing irreversible or outward-facing, unless the task says so — ask with AskUserQuestion instead.";
// What the session is told besides the task: the owner's lines for work they do not watch.
export const rules = () => {
  const owner = ownerFirstName(), name = assistantName();
  return [
    // Both count as the owner's: a session told only that the assistant answers doubts the owner's own answer and asks
    // for confirmation before acting on it.
    `${owner} gave this task to ${name}, their assistant, who passes it on. An answer to your questions comes from ${owner} or from ${name} on their behalf: either is ${owner}'s decision — act on it, do not ask for confirmation.`,
    NOTHING_IRREVERSIBLE,
    "End with a short summary: what you changed, what you verified, what is open.",
  ].join(" ");
};
// What an errand's session is told besides what to find: the browser, nothing bought, the findings to end with.
export const errandRules = () => {
  const owner = ownerFirstName(), name = assistantName();
  return [
    `${owner} asked ${name}, their assistant, to have this found on the web; ${name} passes it on. Work in ${owner}'s browser (the Chrome tools) on the real sites: search, compare, check prices and availability.`,
    "Never buy, book, reserve, order, sign up, subscribe or pay, never submit a form that commits to anything, and enter no payment details: stop before such a step and ask with AskUserQuestion.",
    `End with the best options for ${owner}, at most three, the best first: what it is, its price, what matters (times, conditions, seller) and its link; then what you could not check. Write it in ${languageName()}.`,
  ].join(" ");
};
// The owner's go to a session in their Chrome (an errand's: book it, buy it): the go is for what it names, and the step
// that commits is still asked — its total and payment shown — and the owner's to answer, never the assistant's.
export const chromeGoRules = () => {
  const owner = ownerFirstName(), name = assistantName();
  return [
    `${owner} gave this go to ${name}, their assistant, who passes it on: do what it names in ${owner}'s browser, nothing beyond.`,
    `Before the step that buys, books, pays, sends or otherwise commits, show what it commits to — the total, the payment method, the dates — and ask with AskUserQuestion; ${owner} answers it.`,
    "End with a short summary: what you did, what was committed, what is open.",
  ].join(" ");
};
// The longest report of an errand: its options with their links, not a spoken line.
const ERRAND_REPORT_CHARS = 1500;

// The deck entry an escalated question sits on, one per question (one shared entry replaced its card; on-call learnt it).
export const sessionOf = (askId) => `operator:${askId}`;

const norm = (x) => String(x ?? "").replace(/\s+/g, " ").trim().toLowerCase();
const clip = (x, n) => { const t = String(x ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// A question as the owner reads it: AskUserQuestion's questions, else the tool that wants to run.
function questionOf(ask) {
  if (ask.tool === "AskUserQuestion") return (ask.input?.questions ?? []).map((q) => q.question).join("\n");
  const i = ask.input ?? {};
  return `May it run ${ask.tool}? ${clip(ask.title || ask.description || i.command || i.file_path || i.url || JSON.stringify(i), 300)}`;
}
function optionsOf(ask) {
  if (ask.tool !== "AskUserQuestion") return ["Allow", "Deny"];
  const qs = ask.input?.questions ?? [];
  return qs.length === 1 ? (qs[0].options ?? []).map((o) => o.label) : [];
}

// the owner's words (their card, the phone, voice) as the session's answer: an option by its number or name, else their own.
export function answerFrom(ask, text, pick) {
  const t = String(text ?? "").trim();
  if (ask.tool === "AskUserQuestion") {
    const qs = ask.input?.questions ?? [];
    return { answers: Object.fromEntries(qs.map((q) => [q.question, qs.length === 1 ? pick(t, (q.options ?? []).map((o) => o.label)) : t])) };
  }
  const chosen = pick(t, ["Allow", "Deny"]);
  // Only a bare yes allows: "yes, but don't delete" is no yes (the first word alone once allowed it). Anything more goes
  // back as their words, a denial the session reads and asks again on.
  if (/^(allow|erlauben|erlaubt|ja|yes|ok|okay|go)[\s.!]*$/i.test(chosen)) return { allow: true };
  const reason = chosen.replace(/^(deny|ablehnen|nein|no)\b[\s:,.;–-]*/i, "").trim();
  return { allow: false, message: reason || "The user declined this." };
}

// What the session did and said since the task, for a judgment: its words, the tools it ran.
function contextOf(items) {
  const lines = items.map((i) => (i.kind === "text" && i.text ? i.text
    : i.kind === "tool" ? `[${i.name}${i.input?.description || i.input?.command ? ` · ${clip(i.input.description || i.input.command, 120)}` : ""}]`
    : i.kind === "user" ? `Owner: ${i.text}` : null)).filter(Boolean);
  const all = lines.join("\n");
  return all.length > CONTEXT_CHARS ? `…${all.slice(-CONTEXT_CHARS)}` : all;
}

const judge = () => {
  const owner = ownerFirstName();
  return `You operate a Claude Code session on ${owner}'s behalf: you gave it ${owner}'s task, and now it asks a question.
Answer it only when you are sure what ${owner} would answer: the answer follows from the task or from what the session found, or it is a routine choice without lasting consequence.
Leave it to ${owner} when it is a product or design decision they have not made, when the options trade off things they care about, when it is irreversible or outward-facing (push, merge, deploy, release, infrastructure apply, deleting data or resources, messaging people), or when you are unsure.
Reply with JSON only, one of:
{"sure": true, "answers": {"<question text>": "<an option's label, or a short answer>"}, "why": "<one sentence>"} — for questions (every question needs an answer)
{"sure": true, "allow": true, "why": "<one sentence>"} or {"sure": true, "allow": false, "message": "<why not, for the session>", "why": "<one sentence>"} — for a tool that asks to run
{"sure": false, "why": "<one sentence for ${owner}: what is open>"}`;
};

// Spoken at the owner's desk: short, no code in backticks.
const summary = () => {
  const owner = ownerFirstName();
  return `Sum up for ${owner}, as ${assistantName()} speaks to them, what a Claude Code session did on a task they gave: what is done, what is open, what they need to look at. At most two short sentences, under 40 words, to ${owner} directly; the session's words may address the assistant — never pass that on. Plain spoken words: no markdown, no backticks, no lists, no code names or file paths unless ${owner} cannot act without them. Answer in ${languageName()}.`;
};

// errandsDir(): the folder an errand's session works in (it needs no repository).
export function createOperator({ host, llm, cards, deliver, resolveRepo, errandsDir = () => null, models = {}, log = console }) {
  const jobs = new Map(); // session key → { key, kind?, title, task, repo, cwd, sentId, startedAt, asks: Set, cards: Map askId → cardId }
  let unsub = null;

  const repoOfSession = (x) => norm(x.repo ?? (x.cwd ? path.basename(x.cwd.replace(/[\\/]+$/, "")) : null));
  const latest = (xs) => [...xs].sort((a, b) => String(b.lastAt ?? b.startedAt ?? "").localeCompare(String(a.lastAt ?? a.startedAt ?? "")))[0] ?? null;

  // The session for a task: the one named, else a new one in its repository, else a new one in the folder given (a task
  // about no code: a mail to answer). Returns { how, key | sessionId | cwd, … }.
  function choose({ session, repo, cwd = null }) {
    const live = host.overview().filter((x) => x.status !== "ended" && !x.owner);
    const free = live.filter((x) => x.status === "idle" && !jobs.has(x.key));
    const asleep = host.dormant().filter((k) => !k.owner);
    if (session) {
      const n = norm(session);
      const named = (x) => x.key === session || (x.title && norm(x.title).includes(n));
      const idle = latest(free.filter(named));
      if (idle) return { how: "free", key: idle.key, title: idle.title, cwd: idle.cwd, repo: repoOfSession(idle) };
      const dormant = latest(asleep.filter(named));
      if (dormant) return { how: "woken", sessionId: dormant.sessionId, title: dormant.title, cwd: dormant.cwd, repo: repoOfSession(dormant) };
      const busy = live.find(named);
      // Wait, never elsewhere: a task meant for this one session (a nightly round that pushes) must not run twice on a checkout.
      if (busy && !repo) throw Object.assign(new Error(`${busy.title ?? busy.key} is ${jobs.has(busy.key) ? `on another task of Kepler's ("${jobs.get(busy.key).title}")` : busy.status} — not given; wait until it is free`), { status: 409 });
      if (!repo) throw Object.assign(new Error(`no session named "${session}"`), { status: 404 });
    }
    if (!repo && cwd) return { how: "new", cwd, repo: path.basename(String(cwd).replace(/[\\/]+$/, "")) };
    const r = resolveRepo(repo);
    if (!r) throw Object.assign(new Error(`no repository "${repo}"`), { status: 404 });
    return { how: "new", cwd: r.path, repo: r.name };
  }

  // the owner's task into a session: the session it went to and how it got there (free, woken, new).
  // files: absolute paths that go along with the task (a mail's attachments).
  async function assign({ task, title, session = null, repo = null, cwd = null, files = [] }) {
    const t = String(task ?? "").trim();
    if (!t) throw Object.assign(new Error("a task needs words"), { status: 400 });
    if (!session && !repo && !cwd) throw Object.assign(new Error("name a session or a repository"), { status: 400 });
    const name = clip(title || t, 80);
    const c = choose({ session, repo, cwd });
    let key = c.key, sessionTitle = c.title;
    if (c.how === "woken") {
      const m = await host.wake(c.sessionId);
      key = m.key;
      sessionTitle = m.title ?? sessionTitle;
      if (m.permissionMode !== "bypassPermissions") await host.setMode(key, "bypassPermissions");
    } else if (c.how === "new") {
      const m = await host.start({ cwd: c.cwd, permissionMode: "bypassPermissions", title: name });
      key = m.key;
      sessionTitle = m.title;
    }
    // A session in the owner's Chrome (an errand's, given the go): its questions stay the owner's, as the errand's were.
    const chrome = !!host.list().find((x) => x.key === key)?.chrome;
    const sentId = host.send(key, t, { from: "kepler", context: `(${chrome ? chromeGoRules() : rules()})`, files });
    jobs.set(key, { key, ...(chrome && { kind: "errand" }), title: name, task: t, session: sessionTitle ?? name, repo: c.repo, cwd: c.cwd, sentId, startedAt: new Date().toISOString(), asks: new Set(), cards: new Map() });
    unsub ??= host.onChange((k, event) => { if (event !== "delta" && jobs.has(k)) check(k); });
    return { key, session: sessionTitle ?? name, repo: c.repo, how: c.how };
  }

  // An errand on the web (the chat's errand tool): a new session with the owner's Chrome. It buys nothing; to buy or book,
  // the owner gives that same session the go later (assign, by its name).
  async function errand({ task, title }) {
    const t = String(task ?? "").trim();
    if (!t) throw Object.assign(new Error("an errand needs words"), { status: 400 });
    const cwd = errandsDir();
    if (!cwd) throw new Error("no folder for errands");
    const name = clip(title || t, 80);
    const m = await host.start({ cwd, permissionMode: "bypassPermissions", title: name, chrome: true });
    const sentId = host.send(m.key, t, { from: "kepler", context: `(${errandRules()})` });
    jobs.set(m.key, { key: m.key, kind: "errand", title: name, task: t, session: m.title ?? name, repo: "web", cwd, sentId, startedAt: new Date().toISOString(), asks: new Set(), cards: new Map() });
    unsub ??= host.onChange((k, event) => { if (event !== "delta" && jobs.has(k)) check(k); });
    return { key: m.key, session: m.title ?? name };
  }

  function check(key) {
    const job = jobs.get(key);
    if (!job) return;
    const s = host.list().find((x) => x.key === key);
    if (!s || s.status === "ended") { finish(job, { ended: true }); return; }
    const open = host.asksOf(key);
    for (const a of open) if (!job.asks.has(a.id)) { job.asks.add(a.id); decide(job, a).catch((e) => log.warn(`[operator] the question of ${job.session} went nowhere: ${e.message}`)); }
    // A question the owner answered in the session themselves: its card goes.
    for (const askId of job.cards.keys()) if (!open.some((a) => a.id === askId)) { cards.drop(sessionOf(askId)); job.cards.delete(askId); }
    if (s.status === "idle" && host.itemsAfter(key, job.sentId).some((i) => i.kind === "result")) finish(job);
  }

  const stillOpen = (job, askId) => jobs.get(job.key) === job && host.asksOf(job.key).some((a) => a.id === askId);

  // The owner's rule: the assistant answers itself when it is sure, else the owner decides.
  async function decide(job, ask) {
    // An errand's question is about buying, booking or a choice of the owner's: never answered for them.
    if (job.kind === "errand") { await escalate(job, ask, null); return; }
    let v;
    try {
      const r = await llm({
        caller: "operator-judge", model: models.judge, systemInstruction: judge(), disableThinking: true,
        question: `${ownerFirstName()}'s task:\n${job.task}\n\nWhat the session did and said since (latest last):\n${contextOf(host.itemsAfter(job.key, job.sentId))}\n\nIts question (${ask.tool}):\n${ask.tool === "AskUserQuestion" ? JSON.stringify(ask.input?.questions ?? [], null, 1) : questionOf(ask)}`,
      });
      v = r.json ?? {};
    } catch (e) {
      v = { sure: false, why: `I could not judge it (${clip(e.message, 120)})` };
    }
    if (!stillOpen(job, ask.id)) return; // the owner was faster
    const qs = ask.input?.questions ?? [];
    const answered = ask.tool === "AskUserQuestion" ? v.answers && qs.every((q) => String(v.answers[q.question] ?? "").trim()) : typeof v.allow === "boolean";
    if (v.sure === true && answered) {
      host.answer(job.key, ask.id, ask.tool === "AskUserQuestion"
        ? { answers: Object.fromEntries(qs.map((q) => [q.question, String(v.answers[q.question]).trim()])), from: "kepler" }
        : { allow: v.allow, message: v.allow ? undefined : v.message, from: "kepler" });
      return;
    }
    await escalate(job, ask, v.sure === true ? "my answer did not fit the question" : v.why);
  }

  // A card to the owner, on the phone too: their answer goes to the session (answered).
  async function escalate(job, ask, why) {
    const question = questionOf(ask), options = optionsOf(ask);
    const result = `${job.session} (${job.repo}) on "${job.title}".${why ? ` ${assistantName()}: ${clip(why, 300)}` : ""}`;
    const id = cards.create({ cwd: job.cwd, result, question, options, owner: { kind: "operator", key: job.key, askId: ask.id, label: job.session } });
    cards.bind(id, sessionOf(ask.id));
    job.cards.set(ask.id, id);
    const listed = options.map((o, i) => `${i + 1}) ${o}`).join("\n");
    try {
      await deliver.ask(phrase(PHRASES, "question", { session: job.session, question, options: listed ? `\n${listed}` : "" }), { id, target: job.session, question, options, urgent: false });
    } catch (e) { log.warn(`[operator] the question of ${job.session} did not reach the phone: ${e.message}`); }
  }

  // Their answer from the card (deck, phone, voice).
  function answered(owner, text) {
    cards.drop(sessionOf(owner.askId));
    const job = jobs.get(owner.key);
    job?.cards.delete(owner.askId);
    let ask;
    try { ask = host.asksOf(owner.key).find((a) => a.id === owner.askId); } catch { return; } // the session is gone
    if (ask) host.answer(owner.key, ask.id, answerFrom(ask, text, cards.pick));
  }

  // The turn is over (or the session ended): the owner hears what came of it.
  function finish(job, { ended = false } = {}) {
    jobs.delete(job.key);
    for (const askId of job.cards.keys()) cards.drop(sessionOf(askId));
    let items = [];
    try { items = host.itemsAfter(job.key, job.sentId); } catch { /* the session is gone */ }
    const result = items.filter((i) => i.kind === "result").at(-1);
    const said = items.filter((i) => i.kind === "text" && i.text).at(-1)?.text ?? "";
    // A new session is named after its task: the name once.
    const what = job.session === job.title ? phrase(PHRASES, "titled", { title: job.title }) : phrase(PHRASES, "sessionWith", { session: job.session, title: job.title });
    const head = ended ? phrase(PHRASES, "ended", { what })
      : result && !result.ok ? phrase(PHRASES, "interrupted", { what, why: result.error ?? result.subtype })
      : phrase(PHRASES, "done", { what });
    (async () => {
      let body = "";
      // An errand's findings are the report: its options with prices and links, as the session wrote them.
      if (job.kind === "errand") body = said.length > ERRAND_REPORT_CHARS ? `${said.slice(0, ERRAND_REPORT_CHARS - 1).trimEnd()}…` : said.trim();
      else if (said) {
        try { body = String((await llm({ caller: "operator-summary", model: models.summary, systemInstruction: summary(), disableThinking: true, question: `Task: ${job.task}\n\nThe session's last words:\n${said.slice(-CONTEXT_CHARS)}` })).text ?? "").trim(); }
        catch (e) { body = phrase(PHRASES, "noSummary", { error: clip(e.message, 120) }); }
      }
      await deliver.report(body ? `${head} ${body}` : head);
    })().catch((e) => log.warn(`[operator] the report on ${job.session} did not go out: ${e.message}`));
  }

  const jobOf = (key) => { const j = jobs.get(key); return j ? { title: j.title, startedAt: j.startedAt } : null; };

  return { assign, errand, answered, jobOf };
}

const operator = createOperator({
  host: sessionHost,
  // The owner set it going: never held by the background budget, not counted in it.
  llm: async (args) => { const { callBrainLlm } = await import("../brain/llm.js"); return forOwner(() => callBrainLlm({ ...args, interactive: true })); },
  cards: { create: createCard, bind: bindCard, drop: dropSession, pick: pickAnswer },
  deliver: {
    ask: async (message, card) => (await import("./proactiveDispatcher.js")).pushToPhone({ message, severity: "high", sources: ["operator"], triggerSource: "operator", cfg: getConfig(), card }),
    report: async (message) => (await import("./proactiveDispatcher.js")).dispatchProactiveDecision({ decision: { message, severity: "high", sources: ["operator"] }, triggerSource: "operator", cfg: getConfig() }),
  },
  resolveRepo,
  errandsDir: () => {
    const dir = path.join(DATA_DIR, "errands");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  },
  models: { get judge() { return getConfig().operator?.model ?? chatModel(); }, get summary() { return fastModel(); } },
});
export const { assign, errand, jobOf } = operator;

setCardHandler("operator", (owner, answer) => {
  try { operator.answered(owner, answer); } catch (e) { console.warn(`[operator] the owner's answer did not reach ${owner.label}: ${e.message}`); }
});
