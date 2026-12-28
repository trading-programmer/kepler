// Kepler drives a session for the owner (assistant/operator.js): which session takes a task, the task with the owner's rules, a
// question Kepler answers when they is sure and hands the owner otherwise (a card, the phone), and the report when the work
// is really over — every touch a job kept in session_jobs, a restart's cut-off told. A fake session host, judge and phone
// stand in; core/db.js is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createOperator, answerFrom, sessionOf, rules } from "../../assistant/operator.js";
import { pickAnswer } from "../../assistant/deck.js";
import { insertJob } from "../../core/db/jobs.js";
import db from "../../core/db.js";
import sessionTools from "../../assistant/tools/sessions.js";
process.env.ANTHROPIC_API_KEY ??= "test-key"; // core/llm.js claudeEnv needs one; no test reaches the API

const tick = () => new Promise((r) => setImmediate(r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SETTLE = 5;
const lastRow = () => db.prepare("SELECT * FROM session_jobs ORDER BY id DESC LIMIT 1").get();

function fakeHost({ sessions = [], asleep = [], transcripts = {} } = {}) {
  const all = new Map(sessions.map((x) => [x.key, { status: "idle", ...x, items: [], asks: [] }]));
  const watchers = new Set(), calls = { sent: [], answered: [], started: [], woken: [], modes: [] };
  let n = 0;
  const emit = (key, event) => { for (const fn of watchers) fn(key, event); };
  const meta = ({ items, asks, ...m }) => m;
  const add = (key, init) => { all.set(key, { status: "idle", items: [], asks: [], ...init, key }); return meta(all.get(key)); };
  const host = {
    overview: () => [...all.values()].map(meta),
    list: () => [...all.values()].map(meta),
    dormant: () => asleep.filter((k) => ![...all.values()].some((s) => s.sessionId === k.sessionId)),
    wake: async (sessionId) => { calls.woken.push(sessionId); const k = asleep.find((x) => x.sessionId === sessionId); return add(`woke-${sessionId}`, { ...k, permissionMode: "default" }); },
    start: async (opts) => { calls.started.push(opts); return add("new-1", { cwd: opts.cwd, title: opts.title, permissionMode: opts.permissionMode, ...(opts.chrome && { chrome: true }) }); },
    setMode: async (key, mode) => { calls.modes.push([key, mode]); },
    send: (key, text, opts) => {
      const s = all.get(key), id = `u${++n}`;
      calls.sent.push({ key, text, opts });
      s.items.push({ id, kind: "user", text, from: opts.from });
      s.status = "working";
      emit(key, "item");
      return id;
    },
    answer: (key, id, a) => {
      const s = all.get(key);
      if (!s.asks.some((x) => x.id === id)) throw Object.assign(new Error("that question is no longer open"), { status: 404 });
      calls.answered.push({ key, id, ...a });
      s.asks = s.asks.filter((x) => x.id !== id);
      s.status = "working";
      emit(key, "item");
    },
    asksOf: (key) => all.get(key).asks,
    inBackground: (key) => !!all.get(key).bg,
    // A gone session's last words on disk (a job cut off by a restart).
    transcriptLastWords: async (sessionId) => transcripts[sessionId] ?? null,
    itemsAfter: (key, id) => { const items = all.get(key).items, i = id ? items.findIndex((x) => x.id === id) : -1; return items.slice(i + 1); },
    onChange: (fn) => { watchers.add(fn); return () => watchers.delete(fn); },
    // What the session does meanwhile.
    say: (key, item) => { all.get(key).items.push(item); emit(key, "item"); },
    ask: (key, ask) => { const s = all.get(key); s.asks.push(ask); s.items.push({ ...ask, kind: "ask" }); s.status = "waiting"; emit(key, "item"); },
    done: (key, { ok = true } = {}) => { const s = all.get(key); s.items.push({ id: `r${++n}`, kind: "result", ok, subtype: ok ? "success" : "error_during_execution", error: ok ? null : "interrupted" }); emit(key, "item"); s.status = "idle"; emit(key, "meta"); },
    end: (key) => { all.get(key).status = "ended"; emit(key, "meta"); },
    // A helper or a background command at work, or its end.
    background: (key, on) => { all.get(key).bg = on; emit(key, "item"); },
    // A turn the session takes on its own (the CLI woke it when its background work ended).
    ownTurn: (key) => { all.get(key).status = "working"; emit(key, "meta"); },
  };
  return { host, calls };
}

function rig({ sessions, asleep, transcripts, verdict = { sure: false, why: "a product decision" }, summary = "Alles erledigt.", goesOn } = {}) {
  const { host, calls } = fakeHost({ sessions, asleep, transcripts });
  const out = { cards: [], bound: [], dropped: [], asked: [], reports: [], origins: [], llm: [] };
  const op = createOperator({
    host,
    llm: async (args) => { out.llm.push(args); return args.caller === "operator-judge" ? { json: await (typeof verdict === "function" ? verdict(args) : verdict) } : { text: summary }; },
    cards: { create: (c) => { out.cards.push(c); return `card-${out.cards.length}`; }, bind: (id, s) => out.bound.push([id, s]), drop: (s) => out.dropped.push(s), pick: pickAnswer },
    deliver: { ask: async (message, card) => { out.asked.push({ message, card }); }, report: async (message, { origin }) => { out.reports.push(message); out.origins.push(origin); } },
    resolveRepo: (name) => ({ "web-app": { name: "web-app", path: "C:/code/web-app" }, kepler: { name: "Kepler", path: "C:/code/Kepler" } })[String(name).toLowerCase()] ?? null,
    errandsDir: () => "C:/kepler/data/errands",
    log: { warn() {} },
    settleMs: SETTLE, goesOn,
  });
  return { op, host, calls, out };
}

const QUESTION = { id: "a1", tool: "AskUserQuestion", input: { questions: [{ question: "Which store?", options: [{ label: "Blob" }, { label: "Table" }] }] } };

test("a task goes to the free session it names, with the owner's rules unseen in the chat", async () => {
  const { op, calls } = rig({ sessions: [{ key: "k1", title: "billing main", repo: "web-app", lastAt: "2026-10-31T08:00:00Z" }] });
  const r = await op.assign({ task: "Add a retry to the KQL client", title: "KQL retry", session: "billing" });
  assert.deepEqual(r, { key: "k1", session: "billing main", repo: "web-app", how: "free" });
  assert.equal(calls.sent[0].text, "Add a retry to the KQL client");
  assert.equal(calls.sent[0].opts.from, "kepler");
  assert.equal(calls.sent[0].opts.context, `(${rules()})`);
  assert.deepEqual(op.jobOf("k1").title, "KQL retry");
});

test("a repository gets a new session, never one of the owner's idle there; a busy named one never takes it", async () => {
  const { op, calls } = rig({ sessions: [
    { key: "old", title: "older", repo: "web-app", lastAt: "2026-10-30T08:00:00Z" },
    { key: "mine", title: "the owner's work", repo: "web-app", lastAt: "2026-10-31T08:00:00Z" },
    { key: "busy", title: "billing main", repo: "web-app", status: "working", lastAt: "2026-10-31T09:00:00Z" },
  ] });
  const r = await op.assign({ task: "x", title: "x", repo: "web-app" });
  assert.deepEqual([r.key, r.how], ["new-1", "new"]);
  assert.deepEqual(calls.started[0], { cwd: "C:/code/web-app", permissionMode: "bypassPermissions", title: "x" });
  await assert.rejects(op.assign({ task: "y", title: "y", session: "billing main" }), { status: 409, message: /billing main is working/ });
  // A busy session named is no reason for another in its repository: a task meant for that one session (a nightly round
  // that pushes) would run twice on one checkout. The answer says wait, not where else to go.
  await assert.rejects(op.assign({ task: "y", title: "y", session: "billing main" }), (e) => e.status === 409 && !/repository|new one/i.test(e.message));
});

test("a task about no code (a mail to answer) gets a new session in the folder given; files go along with it", async () => {
  const { op, calls } = rig();
  const r = await op.assign({ task: "Answer the LDAP mail", title: "Mail: LDAP", cwd: "C:/code/", files: ["C:/data/mail-files/ab/list.xlsx"] });
  assert.deepEqual([r.how, r.repo], ["new", "code"]);
  assert.equal(calls.started[0].cwd, "C:/code/");
  assert.deepEqual(calls.sent[0].opts.files, ["C:/data/mail-files/ab/list.xlsx"]);
  await assert.rejects(op.assign({ task: "x", title: "x" }), { status: 400, message: /name a session or a repository/ });
});

test("the owner's assistant session is no session for a task, named or not", async () => {
  const { op, calls } = rig({ sessions: [{ key: "own", title: "Assistant", owner: true, repo: "Kepler", lastAt: "2026-12-05T10:00:00Z" }] });
  await assert.rejects(op.assign({ task: "x", title: "x", session: "Assistant" }), { status: 404 });
  assert.equal((await op.assign({ task: "x", title: "x", session: "Assistant", repo: "Kepler" })).how, "new");
  assert.equal(calls.sent[0].key, "new-1");
});

test("a named session asleep wakes in Bypass; a repository's new one starts", async () => {
  const { op, calls } = rig({ asleep: [{ sessionId: "s-9", title: "billing main", cwd: "C:/code/web-app", repo: "web-app", lastAt: "2026-10-31T07:00:00Z" }] });
  const woken = await op.assign({ task: "x", title: "x", session: "billing" });
  assert.equal(woken.how, "woken");
  assert.deepEqual(calls.woken, ["s-9"]);
  assert.deepEqual(calls.modes, [["woke-s-9", "bypassPermissions"]]);
  const fresh = await op.assign({ task: "Build the operator", title: "Operator", repo: "Kepler" });
  assert.equal(fresh.how, "new");
  assert.deepEqual(calls.started, [{ cwd: "C:/code/Kepler", permissionMode: "bypassPermissions", title: "Operator" }]);
  await assert.rejects(op.assign({ task: "x", title: "x", repo: "nowhere" }), { status: 404 });
});

test("a question Kepler is sure of he answers himself, in the owner's name and marked as his", async () => {
  const { op, host, calls, out } = rig({ sessions: [{ key: "k1", title: "billing main", repo: "web-app" }], verdict: { sure: true, answers: { "Which store?": "Blob" }, why: "the task says blob" } });
  await op.assign({ task: "Keep the templates in blob storage", title: "Templates", session: "Billing" });
  host.say("k1", { id: "t1", kind: "text", text: "Looking at the store." });
  host.ask("k1", QUESTION);
  await tick();
  assert.deepEqual(calls.answered, [{ key: "k1", id: "a1", answers: { "Which store?": "Blob" }, from: "kepler" }]);
  assert.match(out.llm[0].question, /Keep the templates in blob storage[\s\S]*Looking at the store\.[\s\S]*Which store\?/);
  assert.equal(out.cards.length, 0);
});

test("a question he is not sure of goes to the owner as a card, on the phone too, and his answer to the session", async () => {
  const { op, host, calls, out } = rig({ sessions: [{ key: "k1", title: "billing main", repo: "web-app", cwd: "C:/code/web-app" }] });
  await op.assign({ task: "Move the templates", title: "Templates", session: "Billing" });
  host.ask("k1", QUESTION);
  await tick();
  assert.equal(calls.answered.length, 0);
  assert.equal(out.cards[0].question, "Which store?");
  assert.deepEqual(out.cards[0].options, ["Blob", "Table"]);
  assert.deepEqual(out.cards[0].owner, { kind: "operator", key: "k1", askId: "a1", label: "billing main" });
  assert.match(out.cards[0].result, /a product decision/);
  assert.deepEqual(out.bound, [["card-1", sessionOf("a1")]]);
  assert.match(out.asked[0].message, /^Question from billing main: Which store\?\n1\) Blob\n2\) Table/);
  assert.equal(out.asked[0].card.id, "card-1");
  op.answered(out.cards[0].owner, "2");
  assert.deepEqual(calls.answered, [{ key: "k1", id: "a1", answers: { "Which store?": "Table" } }]);
  assert.ok(out.dropped.includes(sessionOf("a1")));
});

test("a card whose question the owner answered in the session himself goes", async () => {
  const { op, host, out } = rig({ sessions: [{ key: "k1", title: "billing main", repo: "web-app" }] });
  await op.assign({ task: "x", title: "x", session: "Billing" });
  host.ask("k1", QUESTION);
  await tick();
  host.answer("k1", "a1", { answers: { "Which store?": "Blob" } }); // in the session tab
  assert.deepEqual(out.dropped, [sessionOf("a1")]);
  op.answered(out.cards[0].owner, "1"); // the card answered late, from the phone: nothing left to answer
});

test("the turn's end reaches the owner with a summary, and the session is free again", async () => {
  const { op, host, out } = rig({ sessions: [{ key: "k1", title: "billing main", repo: "web-app" }], summary: "The retry is in, tests green." });
  await op.assign({ task: "Add a retry", title: "KQL retry", session: "Billing" });
  host.say("k1", { id: "t1", kind: "text", text: "Added the retry; 12 tests pass." });
  host.done("k1");
  assert.equal(op.jobOf("k1"), null);
  await tick();
  assert.deepEqual(out.reports, ["billing main with “KQL retry” is done. The retry is in, tests green."]);
  assert.match(out.llm.at(-1).question, /Added the retry; 12 tests pass\./);
});

test("an interrupted turn and an ended session are reported as such", async () => {
  const { op, host, out } = rig({ sessions: [{ key: "k1", title: "A", repo: "web-app" }, { key: "k2", title: "B", repo: "web-app" }] });
  await op.assign({ task: "x", title: "one", session: "A" });
  await op.assign({ task: "y", title: "two", session: "B" });
  host.done("k1", { ok: false });
  host.end("k2");
  await sleep(SETTLE * 4); // an ended session is told after the quiet: Kepler may be stopping with it
  assert.deepEqual(out.reports.sort(), ["A with “one” was interrupted (interrupted).", "B with “two” ended before it was done."]);
});

test("a new session is named after its task: the report says the name once", async () => {
  const { op, host, out } = rig({ summary: "" });
  const r = await op.assign({ task: "Build the operator", title: "Operator", repo: "Kepler" });
  host.done(r.key);
  await tick();
  assert.deepEqual(out.reports, ["“Operator” is done."]);
});

test("the owner answering in the session while the judge thinks: no card for a question already answered", async () => {
  let release;
  const judged = new Promise((r) => { release = r; });
  const { op, host, calls, out } = rig({ sessions: [{ key: "k1", title: "billing main", repo: "web-app" }], verdict: () => judged });
  await op.assign({ task: "x", title: "x", session: "Billing" });
  host.ask("k1", QUESTION);
  host.answer("k1", "a1", { answers: { "Which store?": "Table" } }); // the owner, in the tab
  release({ sure: false, why: "unsure" });
  await tick(); await tick();
  assert.deepEqual(calls.answered, [{ key: "k1", id: "a1", answers: { "Which store?": "Table" } }]);
  assert.equal(out.cards.length, 0);
});

test("a session that ends with a question open takes its card along", async () => {
  const { op, host, out } = rig({ sessions: [{ key: "k1", title: "billing main", repo: "web-app" }] });
  await op.assign({ task: "x", title: "x", session: "Billing" });
  host.ask("k1", QUESTION);
  await tick();
  assert.equal(out.cards.length, 1);
  host.end("k1");
  assert.deepEqual(out.dropped, [sessionOf("a1")]);
  assert.equal(op.jobOf("k1"), null);
});

test("the owner's words become the session's answer: an option by number or name, allow or deny with his reason", () => {
  const perm = { tool: "Bash", input: { command: "rm -rf dist" } };
  assert.deepEqual(answerFrom(perm, "ja", pickAnswer), { allow: true });
  assert.deepEqual(answerFrom(perm, "1", pickAnswer), { allow: true });
  assert.deepEqual(answerFrom(perm, "2", pickAnswer), { allow: false, message: "The user declined this." });
  assert.deepEqual(answerFrom(perm, "nein, erst die Tests", pickAnswer), { allow: false, message: "erst die Tests" });
  assert.deepEqual(answerFrom(perm, "Ja!", pickAnswer), { allow: true });
  // More than a bare yes is his words, not a yes: "ja nicht löschen" once allowed the deletion.
  assert.deepEqual(answerFrom(perm, "ja nicht löschen", pickAnswer), { allow: false, message: "ja nicht löschen" });
  assert.deepEqual(answerFrom(QUESTION, "Antwort 1", pickAnswer), { answers: { "Which store?": "Blob" } });
  assert.deepEqual(answerFrom(QUESTION, "Cosmos, wie besprochen", pickAnswer), { answers: { "Which store?": "Cosmos, wie besprochen" } });
});

test("an errand gets a new session in the owner's Chrome; its questions are all the owner's; its findings come whole", async () => {
  const { op, host, calls, out } = rig({ verdict: { sure: true, answers: { "Which store?": "Blob" }, why: "obvious" } });
  const r = await op.errand({ task: "Flights Cologne–Palma 22.–30.05., nonstop: the best three with price and link", title: "Flights Mallorca" });
  assert.deepEqual(calls.started, [{ cwd: "C:/kepler/data/errands", permissionMode: "bypassPermissions", title: "Flights Mallorca", chrome: true }]);
  assert.match(calls.sent[0].opts.context, /Never buy, book/);
  host.ask(r.key, QUESTION);
  await tick();
  assert.equal(calls.answered.length, 0, "never answered for the owner, however sure the judge would be");
  assert.equal(out.llm.filter((x) => x.caller === "operator-judge").length, 0);
  assert.equal(out.cards.length, 1);
  const found = "1. Eurowings, 22.05. 07:10, 89 € — https://example.com/a\n2. Ryanair, 22.05. 09:40, 74 € — https://example.com/b";
  host.say(r.key, { id: "t1", kind: "text", text: found });
  host.done(r.key);
  await tick();
  assert.deepEqual(out.reports, [`“Flights Mallorca” is done. ${found}`]);
  assert.equal(out.llm.filter((x) => x.caller === "operator-summary").length, 0, "the findings themselves, not a summary");
});

test("the owner's go to an errand's session (book it): still Chrome's, so the step that commits is asked and the owner's, never the judge's", async () => {
  // the review of 2026-12-17: the go came as an ordinary task — "act on it, do not ask for confirmation" — and the judge,
  // sure from "book option 2", could have confirmed the payment itself
  const { op, host, calls, out } = rig({ verdict: { sure: true, answers: { "Pay 312 € with Visa?": "Yes" }, why: "the task said book option 2" } });
  const r = await op.errand({ task: "Flights Cologne–Palma 22.–30.05., nonstop", title: "Flights Mallorca" });
  host.done(r.key);
  await tick();
  await op.assign({ session: "Flights Mallorca", task: "Book option 2" });
  const go = calls.sent.at(-1);
  assert.equal(go.key, r.key);
  assert.doesNotMatch(go.opts.context, /do not ask for confirmation/);
  assert.match(go.opts.context, /total.*payment.*AskUserQuestion/);
  host.ask(r.key, { id: "a2", tool: "AskUserQuestion", input: { questions: [{ question: "Pay 312 € with Visa?", options: [{ label: "Yes" }, { label: "No" }] }] } });
  await tick();
  assert.equal(calls.answered.length, 0, "never answered for the owner");
  assert.equal(out.llm.filter((x) => x.caller === "operator-judge").length, 0);
  assert.equal(out.cards.length, 1);
});

test("an errand needs words", async () => {
  const { op } = rig();
  await assert.rejects(op.errand({ task: " ", title: "x" }), /an errand needs words/);
});

test("a turn over while its helper runs is not done yet: the turn the session takes on its own at the helper's end is the report", async () => {
  const { op, host, out } = rig({ sessions: [{ key: "k1", title: "billing main", repo: "web-app" }], summary: "The audit is in." });
  await op.assign({ task: "Audit the KQL client", title: "KQL audit", session: "Billing" });
  host.background("k1", true);
  host.say("k1", { id: "t1", kind: "text", text: "A helper audits it; I will report." });
  host.done("k1");
  await sleep(SETTLE * 4);
  assert.deepEqual(out.reports, [], "its helper still runs");
  assert.equal(op.jobOf("k1").title, "KQL audit");
  host.background("k1", false); // the helper ended …
  host.ownTurn("k1"); // … and the CLI woke the session for a turn of its own
  host.say("k1", { id: "t2", kind: "text", text: "The audit found two unbounded queries; both are bounded now." });
  host.done("k1");
  assert.equal(op.jobOf("k1").title, "KQL audit", "told after the quiet that follows background work");
  await sleep(SETTLE * 4);
  assert.deepEqual(out.reports, ["billing main with “KQL audit” is done. The audit is in."]);
  assert.match(out.llm.at(-1).question, /two unbounded queries/);
  assert.deepEqual([lastRow().kind, lastRow().state, lastRow().report], ["assign", "done", out.reports[0]]);
});

test("background work that ends with no turn after it: reported after the quiet", async () => {
  const { op, host, out } = rig({ sessions: [{ key: "k1", title: "A", repo: "web-app" }] });
  await op.assign({ task: "x", title: "one", session: "A" });
  host.background("k1", true);
  host.done("k1");
  host.background("k1", false);
  assert.deepEqual(out.reports, []);
  await sleep(SETTLE * 4);
  assert.deepEqual(out.reports, ["A with “one” is done."]);
});

test("an answer the owner gives in chat is a job: the session's next real end is reported; on a task of Kepler's it adds none", async () => {
  const { op, host, calls, out } = rig({ sessions: [{ key: "k1", title: "billing main", repo: "web-app" }, { key: "k2", title: "web main", repo: "web-app" }], summary: "It took the table store." });
  host.ask("k1", QUESTION); // a session of the owner's own asks
  assert.deepEqual(op.answerFor("k1", QUESTION, "2"), { answers: { "Which store?": "Table" } });
  assert.deepEqual(calls.answered.at(-1), { key: "k1", id: "a1", answers: { "Which store?": "Table" } });
  assert.equal(op.jobOf("k1"), null, "not driven: its next questions stay where they are asked");
  assert.deepEqual([lastRow().kind, lastRow().title, lastRow().state], ["answer", "billing main", "running"]);
  assert.match(lastRow().task, /Which store\?\nAlex's answer: Table/);
  host.ask("k1", { ...QUESTION, id: "a2" });
  await tick();
  assert.equal(out.cards.length + out.llm.length, 0, "never judged, never a card");
  host.answer("k1", "a2", { answers: { "Which store?": "Table" } }); // in its tab
  host.say("k1", { id: "t1", kind: "text", text: "Took the table store and migrated the rows." });
  host.done("k1");
  await tick();
  assert.deepEqual(out.reports, ["“billing main” is done. It took the table store."]);

  await op.assign({ task: "Move the templates", title: "Templates", session: "web main" });
  host.ask("k2", QUESTION);
  await tick();
  const jobs = db.prepare("SELECT COUNT(*) n FROM session_jobs").get().n;
  op.answerFor("k2", QUESTION, "1");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM session_jobs").get().n, jobs, "the task's job goes on");
  assert.equal(op.jobOf("k2").title, "Templates");
  assert.ok(out.dropped.includes(sessionOf("a1")), "the question's card goes");
});

test("the assistant session's helper that runs on past its reply: its end is reported from the turn it then takes on its own", async () => {
  const { op, host, out } = rig({ sessions: [{ key: "own", title: "Kepler", owner: true }], summary: "Both PRs are reviewed." });
  host.say("own", { id: "r0", kind: "result", ok: true });
  host.background("own", true);
  op.helper({ key: "own", request: "Review my two open PRs", sentId: "r0" });
  const jobs = db.prepare("SELECT COUNT(*) n FROM session_jobs").get().n;
  op.helper({ key: "own", request: "Review them again", sentId: "r0" });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM session_jobs").get().n, jobs, "one at a time");
  assert.equal(op.jobOf("own"), null);
  host.background("own", false);
  host.ownTurn("own");
  host.say("own", { id: "t1", kind: "text", text: "Both reviewed: one approved, one with two comments." });
  host.done("own");
  await sleep(SETTLE * 4);
  assert.deepEqual(out.reports, ["“Review my two open PRs” is done. Both PRs are reviewed."]);
  assert.match(out.llm.at(-1).question, /one approved, one with two comments/);
  assert.deepEqual([lastRow().kind, lastRow().session, lastRow().state], ["helper", "Kepler", "done"]);
});

test("at start, a job still running was cut off by the restart: told once; one whose session runs again is followed on", async () => {
  db.exec("DELETE FROM session_jobs");
  const cut = insertJob({ sessionKey: "old-1", sessionId: "s-gone", session: "billing main", kind: "assign", title: "KQL retry", task: "Add a retry", sentId: "u1" });
  const helperJob = insertJob({ sessionKey: "old-2", session: "Kepler", kind: "helper", title: "Review my PRs", sentId: "r0" });
  const live = insertJob({ sessionKey: "old-3", sessionId: "s-live", session: "web main", kind: "assign", title: "Templates", task: "Move them", sentId: "u7" });
  const { op, host, out } = rig({ sessions: [{ key: "k3", title: "web main", repo: "web-app", sessionId: "s-live", status: "working" }],
    transcripts: { "s-gone": "Retry added, tests green. Restarting Kepler now." } });
  host.say("k3", { id: "u7", kind: "user", text: "Move them" });
  op.recover();
  await tick();
  // the gone session's transcript gives its last words: a session that restarted Kepler wrote its report just before
  const cutText = "billing main with “KQL retry” was cut off when Kepler restarted. Its last words: “Retry added, tests green. Restarting Kepler now.”";
  assert.deepEqual(out.reports.sort(), [cutText, "“Review my PRs” was cut off when Kepler restarted."]);
  const row = (id) => db.prepare("SELECT * FROM session_jobs WHERE id = ?").get(id);
  assert.deepEqual([row(cut).state, row(helperJob).state, row(live).state], ["cut-off", "cut-off", "running"]);
  assert.equal(row(cut).report, cutText);
  assert.equal(row(live).sessionKey, "k3");
  assert.equal(op.jobOf("k3").title, "Templates");
  op.recover();
  await tick();
  assert.equal(out.reports.length, 2, "told once");
  host.say("k3", { id: "t1", kind: "text", text: "Moved." });
  host.done("k3");
  await tick();
  assert.equal(out.reports.length, 3);
  assert.equal(row(live).state, "done");
});

test("a job keeps where it was ordered, and its end is reported there: every kind of touch, the PC when nobody said", async () => {
  const { op, host, out } = rig({ sessions: [{ key: "k1", title: "billing main", repo: "web-app" }, { key: "k2", title: "web main", repo: "web-app" }, { key: "own", title: "Kepler", owner: true }] });
  const ends = async (key, origin) => {
    assert.equal(lastRow().origin, origin);
    host.done(key);
    await tick();
    assert.equal(out.origins.at(-1), origin);
  };
  await op.assign({ task: "Add a retry", title: "KQL retry", session: "billing", origin: "phone" });
  await ends("k1", "phone");
  await op.assign({ task: "Add a retry", title: "KQL retry", session: "billing" });
  await ends("k1", "pc");
  await op.errand({ task: "Flights to Palma", title: "Flights", origin: "phone" });
  await ends("new-1", "phone");
  host.say("k2", { id: "t0", kind: "text", text: "Which store?" });
  host.ask("k2", QUESTION);
  op.answerFor("k2", QUESTION, "1", { origin: "phone" });
  await ends("k2", "phone");
  host.say("own", { id: "r0", kind: "result", ok: true });
  op.helper({ key: "own", request: "Review my PRs", sentId: "r0", origin: "phone" });
  await ends("own", "phone");
});

test("the work of a session that had Kepler started again itself is not told as broken off: it goes on", async () => {
  db.exec("DELETE FROM session_jobs");
  const own = insertJob({ sessionKey: "old-1", sessionId: "s-goes-on", session: "web main", kind: "talk", title: "How far are you?", sentId: "u1" });
  insertJob({ sessionKey: "old-2", sessionId: "s-gone", session: "billing main", kind: "talk", title: "And you?", sentId: "u2" });
  const { op, out } = rig({ goesOn: (id) => id === "s-goes-on" });
  op.recover();
  await tick();
  assert.equal(out.reports.length, 1);
  assert.match(out.reports[0], /^billing main/);
  assert.equal(db.prepare("SELECT state FROM session_jobs WHERE id = ?").get(own).state, "cut-off");
});

test("a job ordered from the phone and cut off by a restart is told there; one followed on still ends there", async () => {
  db.exec("DELETE FROM session_jobs");
  insertJob({ sessionKey: "old-1", session: "billing main", kind: "assign", title: "KQL retry", sentId: "u1", origin: "phone" });
  insertJob({ sessionKey: "old-2", session: "Kepler", kind: "helper", title: "Review my PRs", sentId: "r0" });
  insertJob({ sessionKey: "old-3", sessionId: "s-live", session: "web main", kind: "assign", title: "Templates", sentId: "u7", origin: "phone" });
  const { op, host, out } = rig({ sessions: [{ key: "k3", title: "web main", repo: "web-app", sessionId: "s-live", status: "working" }] });
  host.say("k3", { id: "u7", kind: "user", text: "Move them" });
  op.recover();
  await tick();
  assert.deepEqual(out.origins, ["phone", "pc"]);
  host.done("k3");
  await tick();
  assert.deepEqual(out.origins, ["phone", "pc", "phone"]);
});

test("jobsOverview: what runs and since when, what ended in the last day with its state and report", async () => {
  db.exec("DELETE FROM session_jobs");
  const { op, host } = rig({ sessions: [{ key: "k1", title: "billing main", repo: "web-app" }, { key: "k2", title: "web main", repo: "web-app" }] });
  await op.assign({ task: "Add a retry to the KQL client", title: "KQL retry", session: "billing" });
  await op.assign({ task: "Move the templates", title: "Templates", session: "web" });
  host.done("k2", { ok: false });
  await tick();
  const overview = await sessionTools.find((t) => t.name === "jobsOverview").handler({});
  assert.match(overview, /^Running:\n- "KQL retry" in billing main \(assign\) since \w{3} \d{4}-\d\d-\d\d \d\d:\d\d UTC: Add a retry to the KQL client\n/);
  assert.match(overview, /Ended in the last 24 hours:\n- "Templates" in web main \(assign\) — failed at .+ UTC: web main with “Templates” was interrupted \(interrupted\)\.$/);
});
