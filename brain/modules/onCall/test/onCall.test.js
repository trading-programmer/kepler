// The watchdog module: signals and their proof, the one outlier rule, the watcher's pass, what calls a round, what a
// round's verdict does to the plan and to the owner's notification, and what an answer does to the signals. core/db.js
// is in memory under node --test; the MCP servers, the worker runs and the notification are stubs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { upsertGithubRun, insertSessionRun, updateSessionRun, addRunEvent, setMeta as keplerSetMeta } from "../../../../core/db.js";
import { getConfig } from "../../../../core/config.js";
import { REPO_ROOT } from "../../../../core/workspace.js";
import { openCards, deckState } from "../../../../assistant/deck.js";
import { insertSignal, getSignal, readSignals, readHistory, readRounds, getRound, insertRound, updateRound, setMeta, getMeta, readOpenEvents, updateSignal, addIgnore, activeIgnores, pruneOld, addMeasurement } from "../store.js";
const updateSignalState = (id, state) => updateSignal(id, { state });
import { specProblem, readSignal } from "../signals.js";
import { outlier, watch, MIN_HISTORY, BROKEN_AFTER } from "../watcher.js";
import { applyPlan, parseVerdict, roundPrompt, surveyPrompt } from "../rounds.js";
import { deliver, answered, readAnswer, alertText, sessionOf, options } from "../alert.js";
import { dueTrigger, followRounds, tick, settings, surveyDue, RETRY_SURVEY_MS, RETRY_ROUND_MS } from "../tick.js";
import { overview } from "../overview.js";
import { act } from "../index.js";

// A fictional owner: the alert's words and the answers' facts name them.
getConfig().identity = { ...(getConfig().identity ?? {}), ownerName: "Alex Morgan", language: "en" };

// A stub of the machine's MCP servers and plugin tools: per tool, what it answers (a function of the arguments, or an
// error); a plugin tool is keyed "kepler/<tool>".
const answerOf = (answers, key, args) => { const a = answers[key]; if (a === undefined) throw new Error(`no tool ${key}`); if (a instanceof Error) throw a; return typeof a === "function" ? a(args) : a; };
const stubSession = (answers) => ({
  async call(server, tool, args) { return answerOf(answers, `${server}/${tool}`, args); },
  async plugin(tool, args) { return answerOf(answers, `kepler/${tool}`, args); },
  async client() { return { listTools: async () => ({ tools: [] }) }; },
  async close() {},
});
const failures = (n) => ({ template: "AvailabilityResults", rows: Array.from({ length: n }, (_, i) => ({ id: i })) });
const tests = { kind: "health", name: "Periodic tests", scope: "region-a", source: { type: "mcp", server: "logs", tool: "availability", args: { sinceMinutes: 120 } }, measure: { count: "rows" } };
const verdict = { alert: true, confidence: "high", scope: "region-a", title: "Disk full", message: "billing-service fails with IOException.", check: "the data disk of billing-01", evidence: [], plan: { add: [], fix: [], retire: [] } };
const tools = (mcp = {}) => ({ mcp, unlisted: {}, plugin: [] });
const run = (summary) => {
  const id = `run-${Math.random().toString(36).slice(2)}`;
  insertSessionRun({ id, kind: "new", template: null, input: "x", title: "Watchdog", repoPath: null, workspace: "none", model: null });
  updateSessionRun(id, { status: "done" });
  addRunEvent(id, { type: "result", summary });
  return id;
};
const json = (v) => "done\n```json\n" + JSON.stringify(v) + "\n```";

test("a signal is a read-only call and a measure; what is wrong with one is said before it counts", () => {
  assert.equal(specProblem(tests), null);
  assert.equal(specProblem({ ...tests, kind: "mood" }), "kind is health or change");
  assert.equal(specProblem({ ...tests, measure: { count: "rows", value: "n" } }), "a health measure is one of count, value, matches, failed, latencyMs");
  assert.equal(specProblem({ ...tests, measure: { matches: "FAILED|ERROR" } }), null);
  assert.match(specProblem({ ...tests, measure: { matches: "(" } }), /matches is no regular expression/);
  assert.equal(specProblem({ name: "Builds", kind: "health", source: { type: "plugin", tool: "getBuilds", args: {} }, measure: { matches: "failed" } }), null);
  assert.equal(specProblem({ name: "Builds", kind: "health", source: { type: "plugin" }, measure: { matches: "failed" } }), "a plugin source needs tool");
  assert.equal(specProblem({ ...tests, measure: { failed: true } }), "failed and latencyMs are for http sources");
  assert.equal(specProblem({ name: "Probe", kind: "health", source: { type: "http", url: "https://x/api/warmup", headers: { "x-key": "s3cr3t" } }, measure: { failed: true } }), 'a header value only as "env:<VARIABLE>"');
  assert.equal(specProblem({ name: "Probe", kind: "health", source: { type: "http", url: "https://x/api/warmup", headers: { "x-key": "env:WARMUP_KEY" } }, measure: { failed: true } }), null);
  assert.equal(specProblem({ name: "Deploys", kind: "change", source: { type: "feed", feed: "github_runs", match: { name: "deploy" } } }), null);
  assert.equal(specProblem({ name: "Deploys", kind: "change", source: { type: "feed", feed: "jira" } }), "feeds: github_runs");
});

test("one rule for every signal: a value breaks with its own past", () => {
  const calm = Array(MIN_HISTORY).fill(0);
  assert.equal(outlier(9, calm.slice(1), { measure: { count: "rows" } }), null); // too little history to tell
  // Usually none: any at all speaks up.
  assert.deepEqual(outlier(1, calm, { measure: { count: "rows" } }), { usual: 0, threshold: 1 });
  assert.equal(outlier(0, calm, { measure: { count: "rows" } }), null);
  assert.equal(outlier(8, Array(8).fill(3), { measure: { count: "rows" } }), null); // three usually: eight is not yet 3×
  assert.deepEqual(outlier(9, Array(8).fill(3), { measure: { count: "rows" } }), { usual: 3, threshold: 9 });
  assert.equal(outlier(9, Array(8).fill(3), { measure: { count: "rows" }, factor: 4.5 }), null); // a signal judged noisy needs more
  // Its learned factor counts in full.
  assert.deepEqual(outlier(14, Array(8).fill(3), { measure: { count: "rows" }, factor: 4.5 }), { usual: 3, threshold: 14 });
  assert.deepEqual(outlier(1, calm, { measure: { failed: true } }), { usual: 0, threshold: 1 });
  assert.equal(outlier(1, Array(8).fill(1), { measure: { failed: true } }), null); // failing all week is no news
  assert.deepEqual(outlier(1500, Array(8).fill(400), { measure: { latencyMs: true } }), { usual: 400, threshold: 1200 });
});

test("the watcher keeps each value's history, records changes after its first look, and marks a signal broken after BROKEN_AFTER failures in a row", async () => {
  const health = insertSignal({ ...tests, spec: { source: tests.source, measure: tests.measure } });
  const deploys = insertSignal({ name: "Deploys", kind: "change", spec: { source: { type: "feed", feed: "github_runs", match: { name: "deploy" } }, measure: {} } });
  const broken = insertSignal({ name: "Alerts", kind: "health", spec: { source: { type: "mcp", server: "alerts", tool: "list", args: {} }, measure: { count: "" } } });
  const ghRun = (id, name, minutesAgo) => upsertGithubRun({ repo: "app", id, name, status: "completed", conclusion: "success", branch: "master", event: "workflow_dispatch", actor: "v", url: `u${id}`, attempt: 1, relevant: false,
    createdAt: new Date(Date.now() - (minutesAgo + 30) * 60_000).toISOString(), updatedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString() });
  ghRun(1, "Release and deploy", 300);
  ghRun(2, "build and test", 200);
  let n = 0;
  // The error names the URL it called with its key: never kept in plain text.
  const session = stubSession({ "logs/availability": () => failures(n), "alerts/list": new Error("server down: GET https://fn.example.com/api/QueryLogs?code=Abc123Def456Ghi789Jkl012Mno345&x=1") });
  const t0 = Date.now();
  const passes = Math.max(MIN_HISTORY, BROKEN_AFTER);
  for (let i = 0; i < passes; i++) {
    const r = await watch({ session, now: t0 + i * 1800_000});
    assert.deepEqual([r.outliers, r.events], [[], []]); // calm, and the deployment before it watched is no news
  }
  assert.equal(readHistory(health, new Date(t0 - 1).toISOString()).length, passes);
  assert.equal(getSignal(broken).state, "broken");
  assert.match(getSignal(broken).lastError, /QueryLogs\[REDACTED\]&x=1/);
  ghRun(3, "Release and deploy", 5);
  n = 4;
  const r = await watch({ session, now: t0 + passes * 1800_000 });
  assert.deepEqual(r.outliers.map((o) => [o.signal, o.value, o.usual, o.threshold]), [[health, 4, 0, 1]]); // usually none: one would have done
  assert.deepEqual(r.events.map((e) => [e.signal, e.id]), [[deploys, "app#3"]]);
  assert.equal(r.errors.length, 0); // the broken one is not read any more
});

test("a signal's reading: a list's length, a number, or the events in the answer", async () => {
  const session = stubSession({ "s/t": { data: { items: [1, 2, 3] }, total: "7", runs: [{ run_id: 5, finished: "2026-09-29T10:00:00Z", name: "deploy" }] } });
  const src = { type: "mcp", server: "s", tool: "t" };
  assert.deepEqual(await readSignal({ kind: "health", spec: { source: src, measure: { count: "data.items" } } }, { session }), { value: 3 });
  assert.deepEqual(await readSignal({ kind: "health", spec: { source: src, measure: { value: "total" } } }, { session }), { value: 7 });
  assert.deepEqual(await readSignal({ kind: "change", spec: { source: src, measure: { list: "runs", id: "run_id", at: "finished", title: "name" } } }, { session }),
    { events: [{ id: 5, at: "2026-09-29T10:00:00Z", title: "deploy" }] });
  await assert.rejects(readSignal({ kind: "health", spec: { source: src, measure: { count: "nope" } } }, { session }), /no list at "nope"/);
  // A plugin tool's text answer: how often a pattern shows in it.
  const builds = stubSession({ "kepler/getBuilds": "nightly: FAILED\nweb-app: passed\ninfra: failed" });
  assert.deepEqual(await readSignal({ kind: "health", spec: { source: { type: "plugin", tool: "getBuilds" }, measure: { matches: "failed" } } }, { session: builds }), { value: 2 });
});

test("a round is called by the morning, by a change settled for an hour, or by an outlier outside its cooldown", () => {
  const set = settings({});
  const at = (h, m = 0) => new Date(2026, 8, 30, h, m).getTime();
  setMeta("morningDay", null);
  assert.equal(dueTrigger(set, { now: at(6, 50) })?.kind, readOpenEvents(new Date(at(6, 50) - set.afterChangeMs).toISOString()).length ? "change" : undefined);
  const morning = dueTrigger(set, { now: at(7, 5) });
  assert.equal(dueTrigger(settings({ morningAt: "" }), { now: at(7, 5) })?.morning, undefined); // empty: no morning round
  assert.throws(() => settings({ morningAt: "7:00" }), /must look like 07:00/);
  assert.ok(morning.morning);
  const o = [{ signal: 999, name: "x", value: 5, usual: 0, threshold: 2 }];
  assert.equal(dueTrigger(set, { now: Date.now(), outliers: o }).kind, "outlier");
  insertRound({ kind: "outlier", trigger: { outliers: o }, runId: null });
  assert.equal(dueTrigger(set, { now: Date.now(), outliers: o })?.outliers, undefined); // cooling down
});

test("a round's plan changes count only once proven; a fix changes only what it names", async () => {
  const session = stubSession({ "logs/availability": failures(0), "logs/other": new Error("403") });
  const before = readSignals().length;
  const done = await applyPlan({
    add: [{ ...tests, name: "Tests B", scope: "region-b", source: { ...tests.source, args: { region: "b" } } }, { ...tests, name: "Broken", source: { ...tests.source, tool: "other" } }, { name: "No kind", source: tests.source }],
    fix: [], retire: [],
  }, 1, { session });
  assert.deepEqual(done.slice(0, 2), [`added #${before + 1} Tests B`, 'not added "Broken": its reading failed: 403']);
  assert.match(done[2], /not added "No kind": kind is health or change/);
  assert.deepEqual(await applyPlan({ add: [{ ...tests, name: "Again", scope: "region-b", source: { ...tests.source, args: { region: "b" } } }], fix: [], retire: [] }, 1, { session }), [`"Again" is #${before + 1} already`]);
  const id = before + 1;
  assert.deepEqual(await applyPlan({ add: [], fix: [{ id, scope: "region-b/latest" }], retire: [{ id: 999 }] }, 2, { session }), [`fixed #${id}`]);
  assert.deepEqual([getSignal(id).name, getSignal(id).scope, getSignal(id).spec.source.args], ["Tests B", "region-b/latest", { region: "b" }]);
  await applyPlan({ add: [], fix: [], retire: [{ id, why: "noise" }] }, 3, { session });
  assert.deepEqual([getSignal(id).state, getSignal(id).why], ["retired", "noise"]);
});

// A wider window judged against a narrower one's readings would be an outlier at once, and the next round would change
// it again.
test("a fix that changes what a signal reads starts its history over; one that only renames it keeps it", async () => {
  const session = stubSession({ "logs/availability": failures(0) });
  const sig = insertSignal({ ...tests, name: "Windowed", spec: { source: tests.source, measure: tests.measure } });
  const at = Date.parse("2026-11-10T08:00:00Z");
  for (let i = 0; i < 8; i++) addMeasurement(sig, new Date(at + i * 600_000).toISOString(), 0);
  const history = () => readHistory(sig, "2026-11-01T00:00:00Z");
  assert.deepEqual(await applyPlan({ add: [], fix: [{ id: sig, scope: "region-a, failed tests only" }], retire: [] }, 1, { session }), [`fixed #${sig}`]);
  assert.equal(history().length, 8);
  assert.deepEqual(await applyPlan({ add: [], fix: [{ id: sig, source: { ...tests.source, args: { sinceMinutes: 360 } } }], retire: [] }, 2, { session }), [`fixed #${sig}`]);
  assert.deepEqual(history(), []);
});

test("the prompts carry no environment: what the watcher saw, the plan, and the rules", () => {
  const p = roundPrompt({ outliers: [{ signal: 3, name: "Periodic tests", scope: "region-a", value: 5, usual: 0, threshold: 2 }], events: [{ signalName: "Deploys", title: "app: Release and deploy (success)", at: "t" }], morning: true },
    { now: new Date("2026-09-29T04:00:00Z"), signals: [{ id: 3, name: "Periodic tests", scope: "region-a", kind: "health", state: "active", spec: { source: { type: "mcp", server: "logs", tool: "availability", args: { region: "a" } }, measure: { count: "rows" } } }] });
  assert.match(p, /- signal #3 Periodic tests \[region-a\]: 5, usually 0 \(threshold 2\)/);
  assert.match(p, /- change \(Deploys\): app: Release and deploy \(success\) at t/);
  // With where it reads, so a round reads the same thing instead of guessing a path.
  assert.match(p, /- #3 Periodic tests \[region-a\] \(health, active\) — logs\/availability \{"region":"a"\}/);
  assert.match(p, /"the same version runs fine elsewhere"\s+does not clear it/);
  const s = surveyPrompt({ tools: { mcp: { logs: [{ name: "availability", description: "d" }] }, unlisted: { logs: ["restart"] },
    plugin: [{ name: "getBuilds", plugin: "ci", description: "the builds", required: [], sample: "nightly: FAILED" }] }, feeds: ["github_runs"], signals: [] });
  assert.match(s, /The reading MCP tools of the owner's Claude setup: \{"logs":\[\{"name":"availability"/);
  assert.match(s, /not listed as reading[\s\S]*logs: restart/);
  assert.match(s, /- getBuilds \(plugin ci\): the builds\n  sample answer: "nightly: FAILED"/);
  assert.match(s, /feed github_runs/);
  assert.doesNotMatch(surveyPrompt({ tools: tools(), signals: [] }), /feed github_runs/); // without the GitHub plugin, no feed
  // The workspace root is the one place the environment shows, and that is config, not code; the answer's language is
  // the owner's.
  for (const text of [p, s]) assert.doesNotMatch(text.replaceAll(REPO_ROOT, "<root>"), /Berlin|German|Azure|Jenkins/);
  for (const text of [p, s]) assert.match(text, /"title": "English, plain words/);
  assert.deepEqual(parseVerdict(json({ ...verdict, plan: { add: [tests] } })).plan, { add: [tests], fix: [], retire: [] });
  assert.equal(parseVerdict('```json\n{"alert": "yes"}\n```'), null);
  // The alert's text is the card he answers: whole, however long.
  const long = parseVerdict(json({ ...verdict, title: "t".repeat(300), message: "m".repeat(1200), check: "c".repeat(600) }));
  assert.deepEqual([long.title.length, long.message.length, long.check.length], [300, 1200, 600]);
});

test("a confident round alerts — held while the owner is muted — a quiet one makes its signal less eager; the answer judges the signal", async () => {
  const cfg = getConfig();
  const sig = insertSignal({ ...tests, name: "Eager", spec: { source: tests.source, measure: tests.measure } });
  const trigger = { outliers: [{ signal: sig, name: "Eager", value: 3, usual: 0, threshold: 2 }] };
  const loud = insertRound({ kind: "outlier", trigger, runId: run(json(verdict)) });
  const quiet = insertRound({ kind: "outlier", trigger, runId: run(json({ ...verdict, alert: false, confidence: "low" })) });
  cfg.silentMode = true;
  await followRounds({ sessionFactory: () => stubSession({}) });
  cfg.silentMode = false;
  assert.deepEqual([getRound(loud).state, getRound(quiet).state], ["held", "quiet"]);
  assert.ok(Math.abs(getSignal(sig).factor - 3.6) < 1e-9); // the quiet round: ×1.2

  const pushed = [];
  await deliver(getRound(loud), { isMuted: async () => false, push: async (message, card) => pushed.push([message, card]) });
  const r = getRound(loud);
  assert.equal(r.state, "alerted");
  assert.equal(pushed[0][0], "Watchdog region-a: Disk full\nbilling-service fails with IOException.\nCheck: the data disk of billing-01");
  assert.equal(pushed[0][0], alertText(verdict));
  assert.equal(openCards().find((c) => c.id === r.cardId).session, sessionOf(loud));
  // Was it worth the owner's attention — not are its words true. The buttons' words are read as the answers they stand
  // for; OK judges nothing (the notice's test below).
  assert.deepEqual([pushed[0][1].question, pushed[0][1].options], ["Worth alerting you?", ["Real problem", "OK", "False alarm", "Ignore"]]);
  assert.deepEqual(["Real problem", "OK", "False alarm", "Right", "Wrong"].map((t) => readAnswer(t).answer), ["right", "ok", "wrong", "right", "wrong"]);

  assert.deepEqual(readAnswer("Wrong, that was the maintenance window"), { answer: "wrong", reason: "that was the maintenance window" });
  const kept = [];
  await answered(loud, "Wrong, that was the maintenance window", { remember: async (f) => kept.push(f) });
  assert.ok(Math.abs(getSignal(sig).factor - 5.4) < 1e-9); // a false alarm: ×1.5
  assert.match(kept[0], /^Watchdog \d{4}-\d{2}-\d{2} \(region-a\): Disk full — billing-service fails with IOException\. Alex: a false alarm: that was the maintenance window\.$/);
  assert.equal(deckState().some((s) => s.id === sessionOf(loud)), false);
});

test("a tick: the survey first, then the watcher's pass, then a round for what stands out", async () => {
  for (const r of readRounds({ limit: 100 })) updateRound(r.id, { state: "quiet" });
  const started = [];
  const start = async (kind, trigger, { prompt }) => { started.push({ kind, trigger, prompt }); return insertRound({ kind, trigger, runId: null }); };
  const done = (id) => updateRound(id, { state: "quiet" });
  const o = {};
  const deps = { start, sessionFactory: () => stubSession({ "logs/availability": failures(0) }), readingTools: async () => tools({ logs: [{ name: "availability" }] }), background: false, quota: () => null };
  // No survey yet: the tick starts one, whatever the plan holds.
  const first = await tick(o, deps);
  assert.deepEqual([first.outcome, started[0].kind], ["survey-started", "survey"]);
  assert.match(started[0].prompt, /"logs":\[\{"name":"availability"\}\]/);
  done(readRounds({ kind: "survey", limit: 1 })[0].id);
  setMeta("morningDay", new Date().toLocaleDateString("sv-SE"));
  // Surveyed: a calm pass calls no round.
  setMeta("watchAt", null);
  assert.equal((await tick(o, deps)).outcome, "no-signal");
  assert.equal(started.length, 1);
});

test("a survey that failed under a restart is tried again after half an hour, a finished one lasts", () => {
  for (const r of readRounds({ limit: 100 })) updateRound(r.id, { state: "quiet" });
  const set = settings({});
  const failed = insertRound({ kind: "survey", trigger: { survey: true }, runId: null });
  updateRound(failed, { state: "failed" });
  const created = Date.parse(getRound(failed).createdAt);
  // The finished surveys of the earlier tests are younger than a week: only this failed one is the newest.
  for (const r of readRounds({ kind: "survey", limit: 100 })) if (r.id !== failed) updateRound(r.id, { state: "failed" });
  assert.equal(surveyDue([], created + 60_000, set), false);                 // not every tick
  assert.equal(surveyDue([], created + RETRY_SURVEY_MS + 1, set), true);     // again after half an hour
  updateRound(failed, { state: "quiet" });
  assert.equal(surveyDue([{ id: 1 }], created + RETRY_SURVEY_MS + 1, set), false); // a finished survey lasts
  assert.equal(surveyDue([{ id: 1 }], created + set.resurveyMs + 1, set), true);   // until the weekly one
});

test("the owner's brief rides in every prompt and wins; changing it, or asking from the station, calls a new survey", async () => {
  const brief = "Only production matters; dev and test stages are not my business.";
  assert.match(surveyPrompt({ tools: tools(), signals: [], brief }), /The owner's brief — what to watch, in their words; where it disagrees with what you infer, it wins:\nOnly production matters/);
  assert.match(roundPrompt({ morning: true }, { brief }), /it wins:\nOnly production matters/);
  assert.match(roundPrompt({ morning: true }, {}), /The owner gave no brief: watch what looks like production/);
  for (const r of readRounds({ kind: "survey", limit: 100 })) updateRound(r.id, { state: "quiet" });
  const done = insertRound({ kind: "survey", trigger: { survey: true }, runId: null });
  updateRound(done, { state: "quiet" });
  const at = Date.parse(getRound(done).createdAt) + RETRY_SURVEY_MS + 1;
  setMeta("surveyBrief", "");
  assert.equal(surveyDue([{ id: 1 }], at, settings({})), false);
  assert.equal(surveyDue([{ id: 1 }], at, settings({ brief })), true);
  setMeta("surveyBrief", brief);
  assert.equal(surveyDue([{ id: 1 }], at, settings({ brief })), false);
  assert.deepEqual(await act({ action: "survey", body: {} }), { requested: true });
  assert.equal(surveyDue([{ id: 1 }], at, settings({ brief })), true);
  setMeta("surveyRequested", false);
});

test("offline: unreachable sources break no signal, and no round starts until the environment answers again", async () => {
  for (const s of readSignals()) if (s.state === "active") updateSignalState(s.id, "retired");
  for (const r of readRounds({ limit: 200 })) updateRound(r.id, { state: "quiet" });
  const a = insertSignal({ ...tests, name: "Behind the firewall", spec: { source: tests.source, measure: tests.measure } });
  const b = insertSignal({ ...tests, name: "Also behind it", spec: { source: { ...tests.source, tool: "other" }, measure: tests.measure } });
  const pub = insertSignal({ ...tests, name: "Public", spec: { source: { ...tests.source, server: "public" }, measure: tests.measure } });
  const offline = stubSession({ "logs/availability": new Error("fetch failed"), "logs/other": new Error("connect ETIMEDOUT 10.1.2.3:8080"), "public/availability": failures(0) });
  for (let i = 0; i < 4; i++) {
    const r = await watch({ session: offline, now: Date.now() + i * 1800_000});
    assert.deepEqual([r.reached, r.missed, r.errors.length], [1, 2, 0]);
  }
  assert.deepEqual([getSignal(a).state, getSignal(b).state, getSignal(a).failures], ["active", "active", 0]); // not broken
  // The tick sees the environment offline: no round, though the morning is due.
  setMeta("morningDay", null);
  setMeta("watchAt", null);
  const started = [];
  const start = async (kind, trigger) => { started.push(kind); return insertRound({ kind, trigger, runId: null }); };
  // Tomorrow 08:00: a morning, and after the real clock the rounds and passes above were stamped with.
  const morning = new Date();
  morning.setDate(morning.getDate() + 1);
  morning.setHours(8, 0, 0, 0);
  const deps = { start, sessionFactory: () => offline, readingTools: async () => tools(), background: false, now: morning.getTime(), quota: () => null };
  assert.equal((await tick({}, deps)).outcome, "offline");
  assert.deepEqual(started, []);
  assert.deepEqual(getMeta("lastPass").missedBy, { logs: 2 }); // what it could not reach, per source
  // Online again: the pass reaches its sources, and the morning round starts.
  const online = stubSession({ "logs/availability": failures(0), "logs/other": failures(0), "public/availability": failures(0) });
  setMeta("watchAt", null);
  assert.equal((await tick({}, { ...deps, sessionFactory: () => online })).outcome, "round-started");
  assert.deepEqual(started, ["morning"]);
  assert.deepEqual([getMeta("lastPass").reached, getMeta("lastPass").missed], [3, 0]); // kept for the station
  assert.deepEqual(getMeta("lastPass").missedBy, {});
});

test("one source unreachable while the rest answer: it watches on, names that source, and its round spends no calls there", async () => {
  for (const s of readSignals()) if (s.state === "active") updateSignalState(s.id, "retired");
  for (const r of readRounds({ limit: 200 })) updateRound(r.id, { state: "quiet" });
  insertSignal({ ...tests, name: "Cloud one", spec: { source: { ...tests.source, server: "cloud-api" }, measure: tests.measure } });
  insertSignal({ ...tests, name: "Cloud two", spec: { source: { ...tests.source, server: "cloud-api", tool: "other" }, measure: tests.measure } });
  insertSignal({ ...tests, name: "Builds", spec: { source: { ...tests.source, server: "ci-server" }, measure: tests.measure } });
  const session = stubSession({ "cloud-api/availability": failures(0), "cloud-api/other": failures(0), "ci-server/availability": new Error("getaddrinfo ENOTFOUND ci.internal.example.com") });
  setMeta("morningDay", null);
  setMeta("watchAt", null);
  const prompts = [];
  const start = async (kind, trigger, { prompt }) => { prompts.push(prompt); return insertRound({ kind, trigger, runId: null }); };
  const morning = new Date();
  morning.setDate(morning.getDate() + 2);
  morning.setHours(8, 0, 0, 0);
  const r = await tick({}, { start, sessionFactory: () => session, readingTools: async () => tools(), background: false, now: morning.getTime(), quota: () => null });
  assert.equal(r.outcome, "round-started");
  assert.deepEqual(getMeta("lastPass").missedBy, { "ci-server": 1 });
  assert.match(prompts[0], /could not reach ci-server/);
  assert.equal(overview({}, { brief: true, now: morning.getTime() }).status.reachable, true);
});

test("a round without its sources — a server of its session that did not start, the network gone — judges nothing and is taken again later", async () => {
  for (const r of readRounds({ limit: 200 })) updateRound(r.id, { state: "quiet" });
  const before = openCards().length;
  // A server had not started in the round's session; the round would call production monitoring blind.
  const blind = run(json({ ...verdict, title: "Production monitoring is blind", unreached: [] }));
  addRunEvent(blind, { type: "mcp_down", summary: "MCP servers that did not start: cloud-api", data: { servers: ["cloud-api"] } });
  const a = insertRound({ kind: "morning", trigger: { morning: true }, runId: blind });
  // The network gone mid-round: nothing it could judge.
  const b = insertRound({ kind: "morning", trigger: { morning: true }, runId: run(json({ ...verdict, alert: false, confidence: "low", unreached: ["logs: fetch failed"] })) });
  setMeta("morningDay", "2026-01-01");
  await followRounds({ sessionFactory: () => stubSession({}) });
  assert.deepEqual([getRound(a).state, getRound(b).state], ["unreached", "unreached"]);
  assert.deepEqual(getRound(a).verdict.unreached, ["MCP server cloud-api did not start"]);
  assert.equal(openCards().length, before); // no card, no push
  assert.equal(getMeta("morningDay"), null); // the morning round is due again

  const started = [];
  const start = async (kind, trigger) => { started.push(kind); return insertRound({ kind, trigger, runId: null }); };
  const at = (ms) => { setMeta("reachedAt", new Date(ms).toISOString()); setMeta("offline", false); setMeta("watchAt", new Date(ms).toISOString()); return ms; };
  const deps = { start, sessionFactory: () => stubSession({}), readingTools: async () => tools(), background: false, quota: () => null };
  const o = { morningAt: "00:00", brief: getMeta("surveyBrief") ?? "" }; // the brief as it is: no survey due
  assert.equal((await tick(o, { ...deps, now: at(Date.now() + 10 * 60_000) })).outcome, "waiting-for-sources");
  assert.equal((await tick(o, { ...deps, now: at(Date.now() + RETRY_ROUND_MS + 60_000) })).outcome, "round-started");
  assert.deepEqual(started, ["morning"]);
  assert.match(parseVerdict(json({ ...verdict, unreached: ["x"] })).unreached[0], /^x$/);
  assert.match(roundPrompt({ morning: true }), /never alert on your own reach/);
});

test("the overview for the station: blind or watching, a health signal against its usual level, a round's trigger cut short, brief without the rest", async () => {
  for (const s of readSignals()) if (s.state === "active") updateSignalState(s.id, "retired");
  for (const r of readRounds({ limit: 200 })) updateRound(r.id, { state: "quiet" });
  const sig = insertSignal({ ...tests, name: "Overview tests", spec: { source: tests.source, measure: tests.measure } });
  // Six calm readings, then one far above them.
  let n = 1;
  const session = stubSession({ "logs/availability": () => failures(n) });
  const t0 = Date.now() - 4 * 3600_000;
  for (let i = 0; i < 7; i++) { n = i === 6 ? 12 : 1; await watch({ session, now: t0 + i * 1800_000}); }
  const events = Array.from({ length: 10 }, (_, i) => ({ signal: sig, eventId: `e${i}`, at: new Date().toISOString(), title: `change ${i}`, signalName: "Deploys", scope: "region-a" }));
  const id = insertRound({ kind: "change", trigger: { kind: "change", events }, runId: null });
  updateRound(id, { state: "alerted", verdictJson: JSON.stringify({ ...verdict, planDone: [] }), alertedAt: new Date().toISOString() });

  setMeta("offline", true);
  setMeta("reachedAt", new Date(Date.now() - 26 * 3600_000).toISOString());
  const blind = overview({});
  assert.equal(blind.status.reachable, false);
  const s = blind.signals.find((x) => x.id === sig);
  assert.deepEqual([s.last.value, s.usual, s.out, s.series.length], [12, 1, true, 7]);
  const r = blind.rounds.find((x) => x.id === id);
  assert.deepEqual([r.trigger.events.length, r.trigger.eventCount, r.verdict.title], [8, 10, "Disk full"]);
  assert.deepEqual(blind.status.alert, { id, title: "Disk full", scope: "region-a", notice: false, alertedAt: getRound(id).alertedAt }); // not answered yet

  setMeta("offline", false);
  setMeta("reachedAt", new Date().toISOString());
  const brief = overview({}, { brief: true });
  assert.equal(brief.status.reachable, true);
  assert.equal("rounds" in brief || "signals" in brief, false);
  updateRound(id, { answer: "right" });
  assert.equal(overview({}, { brief: true }).status.alert, null);
});

test("a round whose run failed judges nothing: its changes and the morning stand, the next round waits a while", async () => {
  for (const r of readRounds({ limit: 200 })) updateRound(r.id, { state: "quiet" });
  for (const s of readSignals()) if (s.state === "active") updateSignalState(s.id, "retired");
  const deploys = insertSignal({ kind: "change", name: "Deploys", scope: "region-a", spec: { source: { type: "feed", feed: "github_runs", match: { name: "deploy" } }, measure: {} } });
  const ev = { id: "run-1", at: new Date(Date.now() - 2 * 3600_000).toISOString(), title: "Release and deploy (failure)" };
  const { addEvents } = await import("../store.js");
  addEvents(deploys, [ev], ev.at, null);
  const failed = `run-${Math.random().toString(36).slice(2)}`;
  insertSessionRun({ id: failed, kind: "new", template: null, input: "x", title: "Watchdog", repoPath: null, workspace: "none", model: null });
  updateSessionRun(failed, { status: "failed" });
  const id = insertRound({ kind: "change", trigger: { kind: "change", morning: true, events: readOpenEvents(new Date().toISOString()) }, runId: failed });
  const { markEvents } = await import("../store.js");
  markEvents(readOpenEvents(new Date().toISOString()), id); // as the tick does when it starts the round
  setMeta("morningDay", "2026-01-05");
  assert.equal(readOpenEvents(new Date().toISOString()).length, 0);

  await followRounds({ sessionFactory: () => stubSession({}) });
  assert.equal(getRound(id).state, "failed");
  assert.deepEqual(readOpenEvents(new Date().toISOString()).map((e) => e.eventId), ["run-1"]); // open again
  assert.equal(getMeta("morningDay"), null);                                                   // the morning due again

  const deps = { start: async () => { throw new Error("no round yet"); }, sessionFactory: () => stubSession({}), readingTools: async () => tools(), background: false, quota: () => null };
  setMeta("reachedAt", new Date().toISOString()); setMeta("offline", false); setMeta("watchAt", new Date().toISOString());
  assert.equal((await tick({ brief: getMeta("surveyBrief") ?? "" }, deps)).outcome, "waiting-after-failure");
});

test("no count a day: its own day budget or Kepler's background budget nearly spent holds rounds — never the watcher", async () => {
  for (const s of readSignals()) if (s.state === "active") updateSignalState(s.id, "retired");
  insertSignal({ ...tests, name: "Read while held", spec: { source: tests.source, measure: tests.measure } });
  insertRound({ kind: "change", trigger: { kind: "change" }, runId: null });
  for (const r of readRounds({ limit: 200 })) updateRound(r.id, { state: "quiet", finishedAt: new Date().toISOString() });
  setMeta("watchAt", null);
  setMeta("lastPass", null);
  const deps = { start: async () => { throw new Error("no round while the budget is spent"); }, sessionFactory: () => stubSession({ "logs/availability": failures(0) }), readingTools: async () => tools(), background: false,
    quota: () => ({ period: "day", unit: "usd", percentUsed: 95 }) };
  const o = { brief: getMeta("surveyBrief") ?? "" };
  assert.equal((await tick(o, deps)).outcome, "plan-full");
  assert.equal(getMeta("planFull").percentUsed, 95); // for the station
  assert.equal(getMeta("lastPass").reached, 1); // the pass ran
  assert.equal(getMeta("offline"), false);
  // Its own budget: today's rounds cost what it may spend a day.
  const costly = run(json({ ...verdict, alert: false, confidence: "low" }));
  updateSessionRun(costly, { costUsd: 2.5 });
  const spent = insertRound({ kind: "morning", trigger: { morning: true }, runId: costly });
  updateRound(spent, { state: "quiet", finishedAt: new Date().toISOString() });
  setMeta("watchAt", new Date().toISOString());
  assert.equal((await tick({ ...o, dailyBudgetUsd: 2 }, { ...deps, quota: () => null })).outcome, "budget-spent");
  assert.deepEqual(getMeta("budget"), { spentUsd: 2.5, limitUsd: 2, spent: true });
  assert.equal(overview({ ...o, dailyBudgetUsd: 2 }, { brief: true }).status.budget.spent, true);
  const { default: db } = await import("../../../../core/db/connection.js");
  db.prepare("DELETE FROM oncall_rounds WHERE id = ?").run(spent); // the later tests' day starts unspent
});

test("on a Copilot model the day's budget is premium requests: the dollars spent hold nothing, the requests do", async () => {
  for (const r of readRounds({ limit: 200 })) updateRound(r.id, { state: "quiet", finishedAt: new Date().toISOString() });
  const paid = (spend) => {
    const id = run(json({ ...verdict, alert: false, confidence: "low" }));
    updateSessionRun(id, spend);
    const r = insertRound({ kind: "morning", trigger: { morning: true }, runId: id });
    updateRound(r, { state: "quiet", finishedAt: new Date().toISOString() });
    return r;
  };
  const rounds = [paid({ costUsd: 2.5 }), paid({ requests: 3 })];
  // What a tick may move on its way (a survey or round it would start), put back after: the later tests' state.
  const KEYS = ["budget", "planFull", "surveyBrief", "surveyRequested", "watchAt", "lastPass", "reachedAt", "offline", "morningDay"];
  const before = Object.fromEntries(KEYS.map((k) => [k, getMeta(k)]));
  setMeta("watchAt", new Date().toISOString());
  const deps = { start: async () => null, sessionFactory: () => stubSession({}), readingTools: async () => tools(), background: false, quota: () => null };
  const o = { brief: getMeta("surveyBrief") ?? "", dailyBudgetUsd: 2, model: "copilot:gpt-5.2" };
  assert.notEqual((await tick({ ...o, dailyRequests: 5 }, deps)).outcome, "budget-spent");
  assert.deepEqual(getMeta("budget"), { unit: "requests", usedRequests: 3, limitRequests: 5, spent: false });
  assert.equal((await tick({ ...o, dailyRequests: 3 }, deps)).outcome, "budget-spent");
  assert.equal(getMeta("budget").spent, true);
  // Back on Claude, the dollars count again.
  assert.equal((await tick({ ...o, model: "claude-haiku-5-5" }, deps)).outcome, "budget-spent");
  assert.deepEqual(getMeta("budget"), { spentUsd: 2.5, limitUsd: 2, spent: true });
  // The station: each round and the week in their unit.
  const ov = overview(o);
  assert.equal(ov.week.requests, 3);
  assert.deepEqual(rounds.map((id) => ov.rounds.find((r) => r.id === id)).map((r) => [r.costUsd, r.requests]), [[2.5, null], [null, 3]]);
  const { default: db } = await import("../../../../core/db/connection.js");
  for (const id of rounds) db.prepare("DELETE FROM oncall_rounds WHERE id = ?").run(id); // the later tests' day starts unspent
  for (const k of KEYS) setMeta(k, before[k] ?? null);
});

test("changes wait an hour after the last change round and go together; an outlier round takes them along", async () => {
  for (const r of readRounds({ limit: 200 })) updateRound(r.id, { state: "quiet" });
  for (const s of readSignals()) if (s.state === "active") updateSignalState(s.id, "retired");
  const { addEvents, markEvents } = await import("../store.js");
  markEvents(readOpenEvents(new Date(Date.now() + 86_400_000).toISOString()), 0); // the earlier tests' changes: seen
  const deploys = insertSignal({ kind: "change", name: "Deploys", scope: "region-a", spec: { source: { type: "feed", feed: "github_runs", match: { name: "deploy" } }, measure: {} } });
  const at = new Date(Date.now() - 2 * 3600_000).toISOString();
  addEvents(deploys, [{ id: "d-1", at, title: "deploy 1" }, { id: "d-2", at, title: "deploy 2" }], at, null);
  insertRound({ kind: "change", trigger: { kind: "change" }, runId: null }); // a change round just now
  const now = Date.now();
  setMeta("morningDay", new Date(now).toLocaleDateString("sv-SE"));
  const set = settings();
  assert.equal(dueTrigger(set, { now }), null); // within the gap: the changes wait
  assert.equal(dueTrigger(set, { now: now + 31 * 60_000 }), null);
  const later = dueTrigger(set, { now: now + 61 * 60_000 });
  assert.deepEqual([later.kind, later.events.map((e) => e.eventId)], ["change", ["d-1", "d-2"]]); // after it: together
  const outlier = { signal: 987654, name: "Errors", scope: "region-a", value: 40, usual: 2, threshold: 6 };
  const withOutlier = dueTrigger(set, { now, outliers: [outlier] });
  assert.deepEqual([withOutlier.kind, withOutlier.events.length], ["outlier", 2]); // an outlier does not wait, and takes them along
});

test("Ignore on an alert: for good or for days and weeks; every round is told, an expired one is not, the station can take it back", async () => {
  assert.deepEqual(readAnswer("Ignore"), { answer: "ignore", days: null, reason: null });
  assert.deepEqual(readAnswer("Ignore 3w translations, fix ships in 1.26.0"), { answer: "ignore", days: 21, reason: "translations, fix ships in 1.26.0" });
  assert.equal(readAnswer("ignore 2 weeks").days, 14);
  assert.equal(readAnswer("ignore for 10 days").days, 10);
  assert.equal(readAnswer("Ignore: known issue").days, null);
  assert.equal(readAnswer("Right: fine").answer, "right"); // the others as they were

  const sig = insertSignal({ ...tests, name: "Ignored errors", spec: { source: tests.source, measure: tests.measure } });
  const id = insertRound({ kind: "outlier", trigger: { kind: "outlier", outliers: [{ signal: sig, name: "Ignored errors", value: 9, usual: 1, threshold: 3 }] }, runId: null });
  updateRound(id, { state: "alerted", verdictJson: JSON.stringify({ ...verdict, scope: "eu prod", title: "nl-NL translations missing", message: "web-app throws IndexOutOfRange." }) });
  const factor = getSignal(sig).factor;
  const kept = [];
  await answered(id, "Ignore 2w: a known bug, the fix ships in 1.26.0", { remember: async (f) => kept.push(f) });
  assert.equal(getRound(id).answer, "ignore");
  assert.equal(getSignal(sig).factor, factor); // an Ignore judges no signal
  const [ignore] = activeIgnores().filter((i) => i.roundId === id);
  assert.equal(ignore.what, "[eu prod] nl-NL translations missing — web-app throws IndexOutOfRange.");
  assert.equal(ignore.reason, "a known bug, the fix ships in 1.26.0");
  assert.ok(Math.abs(Date.parse(ignore.until) - (Date.now() + 14 * 86_400_000)) < 60_000);
  // The reason is a lesson past the Ignore: kept as a fact, without the "ignores" the Ignore ends before.
  assert.equal(kept.length, 1);
  assert.match(kept[0], /nl-NL translations missing — web-app throws IndexOutOfRange\. Alex: a known bug, the fix ships in 1\.26\.0\.$/);
  assert.doesNotMatch(kept[0], /ignores/);

  const prompt = roundPrompt({ morning: true }, { ignores: activeIgnores() });
  assert.match(prompt, /The owner ignores these findings — never alert on them/);
  // That finding, not its kind.
  assert.match(prompt, /covers that finding on those resources only, not its kind[\s\S]*never justifies retiring or weakening a signal/);
  assert.match(prompt, /nl-NL translations missing .*\(owner: a known bug, the fix ships in 1\.26\.0\) — until \d{4}-\d{2}-\d{2}/);
  assert.doesNotMatch(roundPrompt({ morning: true }, { ignores: [] }), /The owner ignores these/);

  const expired = addIgnore({ what: "old", until: new Date(Date.now() - 1000).toISOString() });
  const forGood = addIgnore({ what: "forever" });
  const ids = activeIgnores().map((i) => i.id);
  assert.ok(!ids.includes(expired) && ids.includes(forGood));
  assert.match(roundPrompt({ morning: true }, { ignores: activeIgnores() }), /forever — for good/);

  assert.deepEqual(await act({ action: "unignore", body: { id: forGood } }), { removed: true });
  assert.ok(!activeIgnores().some((i) => i.id === forGood));
  await assert.rejects(act({ action: "mute", body: {} }), /no action "mute"/);

  // A bare Ignore is no fact: every round's prompt lists the ignores, a fact would be a second copy that outlives it.
  const bare = insertRound({ kind: "outlier", trigger: { kind: "outlier", outliers: [] }, runId: null });
  updateRound(bare, { state: "alerted", verdictJson: JSON.stringify({ ...verdict, title: "Noise", message: "Nothing to it." }) });
  const keptBare = [];
  await answered(bare, "Ignore", { remember: async (f) => keptBare.push(f) });
  assert.equal(getRound(bare).answer, "ignore");
  assert.deepEqual(keptBare, []);
});

test("a count at its query's limit cannot rise: a fault of the signal, never added, broken after BROKEN_AFTER readings", async () => {
  const capped = { ...tests, name: "Capped", source: { ...tests.source, args: { sinceMinutes: 120, limit: 5 } } };
  const session = stubSession({ "logs/availability": failures(5) });
  assert.deepEqual(await applyPlan({ add: [capped], fix: [], retire: [] }, 1, { session }), ['not added "Capped": its reading is at its limit of 5, so it could never rise']);
  const id = insertSignal({ ...capped, spec: { source: capped.source, measure: capped.measure } });
  for (const r of readSignals({ state: "active" })) if (r.id !== id) updateSignalState(r.id, "retired");
  const t0 = Date.now() + 50 * 86_400_000;
  for (let i = 0; i < BROKEN_AFTER; i++) await watch({ session, now: t0 + i * 1800_000 });
  assert.deepEqual([getSignal(id).state, readHistory(id, new Date(t0 - 1).toISOString()).length], ["broken", 0]);
  assert.match(getSignal(id).lastError, /saturated: the reading is at its limit of 5/);
});

test("a retired signal is not added again; its round hears why it went; the owner can retire and restore one", async () => {
  const session = stubSession({ "logs/availability": failures(1) });
  const spec = { ...tests, name: "Consent", source: { ...tests.source, args: { consent: true } } };
  const [added] = await applyPlan({ add: [spec], fix: [], retire: [] }, 1, { session });
  const id = Number(/#(\d+)/.exec(added)[1]);
  await applyPlan({ add: [], fix: [], retire: [{ id, why: "only one region, noise" }] }, 2, { session });
  assert.deepEqual(await applyPlan({ add: [{ ...spec, name: "Consent again" }], fix: [], retire: [] }, 3, { session }),
    [`not added "Consent again": #${id} was retired (only one region, noise) — a fix by its id brings it back`]);
  assert.match(roundPrompt({ morning: true }, { signals: [] }), new RegExp(`Retired lately[\\s\\S]*- #${id} Consent \\[region-a\\]: only one region, noise`));
  assert.ok(overview({}).retired.some((r) => r.id === id && r.why === "only one region, noise"));
  // From the station: back into the plan, and out again with the owner's reason.
  assert.deepEqual(await act({ action: "restore", body: { id } }), { id, state: "active" });
  assert.deepEqual(await act({ action: "retire", body: { id } }), { id, state: "retired" });
  assert.equal(getSignal(id).why, "retired by the owner");
  await assert.rejects(act({ action: "retire", body: { id: 987654 } }), /no signal #987654/);
});

test("a round that judged with confidence keeps its verdict and plan though it missed a source; one that could judge nothing does not", async () => {
  for (const r of readRounds({ limit: 100 })) updateRound(r.id, { state: "quiet" });
  // A guessed job path that 404ed must not cost a confident verdict and its plan.
  const sure = insertRound({ kind: "change", trigger: { events: [] }, runId: run(json({ ...verdict, alert: false, confidence: "high", unreached: ["build job release/config-update: 404"] })) });
  const blind = insertRound({ kind: "change", trigger: { events: [] }, runId: run(json({ ...verdict, alert: false, confidence: "low", unreached: ["logs: fetch failed"] })) });
  await followRounds({ sessionFactory: () => stubSession({}) });
  assert.deepEqual([getRound(sure).state, getRound(blind).state], ["quiet", "unreached"]);
});

test("two alerts at once: each its own card, answering one leaves the other on the deck", async () => {
  for (const r of readRounds({ limit: 100 })) updateRound(r.id, { state: "quiet" });
  const a = insertRound({ kind: "outlier", trigger: {}, runId: null });
  const b = insertRound({ kind: "outlier", trigger: {}, runId: null });
  for (const id of [a, b]) { updateRound(id, { verdictJson: JSON.stringify(verdict) }); await deliver(getRound(id), { isMuted: async () => false, push: async () => {} }); }
  // On one shared entry the second card would replace the first.
  assert.deepEqual([a, b].map((id) => openCards().some((c) => c.id === getRound(id).cardId)), [true, true]);
  await answered(a, "Right", { remember: async () => {} });
  assert.equal(openCards().some((c) => c.id === getRound(b).cardId), true);
  assert.deepEqual(overview({}, { brief: true }).status.alert.id, b);
});

test("the module prunes its own: readings past a month, change events past three months", async () => {
  const { default: db } = await import("../../../../core/db/connection.js");
  const ago = (d) => new Date(Date.now() - d * 86_400_000).toISOString();
  const sig = insertSignal({ ...tests, name: "Pruned", spec: { source: tests.source, measure: tests.measure } });
  db.prepare("INSERT INTO oncall_measurements (signal, at, value) VALUES (?, ?, 1), (?, ?, 1)").run(sig, ago(31), sig, ago(2));
  db.prepare("INSERT INTO oncall_events (signal, eventId, at, title, seenAt) VALUES (?, 'old-e', ?, 't', ?), (?, 'new-e', ?, 't', ?)").run(sig, ago(91), ago(91), sig, ago(3), ago(3));
  assert.equal(pruneOld(), 2);
  assert.deepEqual([db.prepare("SELECT COUNT(*) AS n FROM oncall_measurements WHERE signal = ?").get(sig).n, db.prepare("SELECT COUNT(*) AS n FROM oncall_events WHERE signal = ?").get(sig).n], [1, 1]);
});

test("a notice — a fact to know, nothing to judge — reaches the owner with an OK; a bare OK is no fact, a reason on one is; neither judges a signal", async () => {
  const sig = insertSignal({ ...tests, name: "Exposure", spec: { source: tests.source, measure: tests.measure } });
  const before = getSignal(sig).factor;
  const notice = { ...verdict, kind: "notice", title: "Storage opened to the network by hand", message: "Open since 09:43Z.", check: "" };
  assert.equal(parseVerdict(json(notice)).kind, "notice");
  assert.equal(parseVerdict(json(verdict)).kind, "incident"); // a verdict without a kind: an incident, as before
  const id = insertRound({ kind: "change", trigger: { outliers: [{ signal: sig, name: "Exposure", value: 1, usual: 0, threshold: 1 }] }, runId: null });
  updateRound(id, { verdictJson: JSON.stringify(parseVerdict(json(notice))), state: "held" });
  const pushed = [];
  await deliver(getRound(id), { isMuted: async () => false, push: async (message, card) => pushed.push([message, card]) });
  assert.equal(pushed[0][0], "Notice region-a: Storage opened to the network by hand\nOpen since 09:43Z."); // no empty "Check"
  assert.deepEqual([pushed[0][1].options, pushed[0][1].question], [["OK"], "Noted?"]);
  assert.equal(deckState().find((d) => d.id === sessionOf(id)).card.title, "Watchdog notice");
  assert.deepEqual(readAnswer("ok"), { answer: "ok", reason: null });
  const kept = [];
  await answered(id, "OK", { remember: async (f) => kept.push(f) });
  assert.equal(getRound(id).answer, "ok");
  assert.equal(getSignal(sig).factor, before); // an OK judges nothing
  // A bare OK is no fact (it would be the round's own text again), and no store is owed for it.
  assert.deepEqual(kept, []);
  assert.ok(getRound(id).keptAt);

  // A reason on one is a lesson, kept without a "took note".
  const reasoned = insertRound({ kind: "change", trigger: { outliers: [] }, runId: null });
  updateRound(reasoned, { verdictJson: JSON.stringify(parseVerdict(json(notice))), state: "alerted" });
  const keptReason = [];
  await answered(reasoned, "OK: no finding, the machine was offline", { remember: async (f) => keptReason.push(f) });
  assert.equal(keptReason.length, 1);
  assert.match(keptReason[0], /Open since 09:43Z\. Alex: no finding, the machine was offline\.$/);
  assert.ok(getRound(reasoned).keptAt);
});

test("the overview reads its rounds again only when a round was written: polled, it held the event loop for seconds", async () => {
  const { default: db } = await import("../../../../core/db/connection.js");
  const id = insertRound({ kind: "survey", trigger: {}, runId: null });
  const seen = (o) => o.rounds.some((r) => r.id === id);
  assert.equal(seen(overview({})), true);
  // A row written past the store (no version moved): the cached rounds stand.
  const sneaked = Number(db.prepare("INSERT INTO oncall_rounds (kind, triggerJson, state, createdAt) VALUES ('survey', '{}', 'quiet', ?)").run(new Date().toISOString()).lastInsertRowid);
  const before = overview({});
  assert.equal(before.rounds.some((r) => r.id === sneaked), false);
  assert.equal(overview({}, { brief: true }).status.roundsToday, before.status.roundsToday);
  updateRound(id, { state: "quiet" });
  const after = overview({});
  assert.equal(after.rounds.some((r) => r.id === sneaked), true);
  assert.equal(after.status.roundsToday, before.status.roundsToday + 1);
  assert.equal(after.rounds.find((r) => r.id === id).state, "quiet");
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_oncall_events_at'").get(), "the events by their time");
});

test("the overview reads a signal's readings again only when one was written: polled, 30 series held the event loop for seconds", async () => {
  const { default: db } = await import("../../../../core/db/connection.js");
  const spec = { source: tests.source, measure: tests.measure };
  const sig = insertSignal({ ...tests, name: "Polled tests", spec });
  const series = (id) => overview({}).signals.find((s) => s.id === id).series.map((p) => p.value);
  addMeasurement(sig, new Date().toISOString(), 1);
  assert.deepEqual(series(sig), [1]);
  // A reading written past the store (no version moved): the series read before stands.
  const sneak = (id, value) => db.prepare("INSERT INTO oncall_measurements (signal, at, value) VALUES (?, ?, ?)").run(id, new Date().toISOString(), value);
  sneak(sig, 5);
  assert.deepEqual(series(sig), [1]);
  // A signal new since then is read all the same.
  const added = insertSignal({ ...tests, name: "Polled tests, too", spec });
  sneak(added, 7);
  assert.deepEqual(series(added), [7]);
  // A reading through the store: read again.
  addMeasurement(sig, new Date().toISOString(), 2);
  assert.deepEqual(series(sig), [1, 5, 2]);
});

// The survey and the rounds are told what they cannot reach, and why: an unreachable build server is no outage.
test("off the work network the survey and the rounds are told so: what sits behind it is no finding, its signals stay", async () => {
  const off = surveyPrompt({ tools: tools(), signals: [], offWork: true, unreached: ["ci-server"] });
  assert.match(off, /OFF the work network right now/);
  assert.match(off, /never fix or retire a signal because it cannot be read now/);
  assert.match(off, /could not reach ci-server: spend no calls on them/);
  assert.doesNotMatch(off, /is likely down/); // Kepler's own check says so, no guess
  const on = surveyPrompt({ tools: tools(), signals: [] });
  assert.doesNotMatch(on, /OFF the work network/);
  assert.match(on, /never report your own reach/); // the rule holds on the network too
  assert.match(roundPrompt({ outliers: [] }, { offWork: true }), /OFF the work network right now/);
  assert.match(roundPrompt({ outliers: [] }, { unreached: ["ci-server"] }), /could not reach ci-server \(the network or a VPN is likely down\)/);

  // The tick takes it from Kepler's own check (kv_meta), and from the watcher's last pass.
  for (const r of readRounds({ limit: 200 })) updateRound(r.id, { state: "quiet" });
  const now = Date.now() + 3 * 3600_000; // past the retry wait of the surveys before
  setMeta("reachedAt", new Date(now).toISOString());
  setMeta("offline", false);
  setMeta("lastPass", { at: new Date(now).toISOString(), missedBy: { "ci-server": 1 } });
  keplerSetMeta("workNetwork", JSON.stringify({ up: false, at: new Date(now).toISOString() }));
  const started = [];
  const start = async (kind, trigger, { prompt }) => { started.push({ kind, prompt }); return insertRound({ kind, trigger, runId: null }); };
  try {
    const r = await tick({ brief: "a survey off the work network" }, { now, start, sessionFactory: () => stubSession({}), readingTools: async () => tools(), background: false, quota: () => null });
    assert.deepEqual([r.outcome, started[0]?.kind], ["survey-started", "survey"]);
    assert.match(started[0].prompt, /OFF the work network right now/);
    assert.match(started[0].prompt, /could not reach ci-server/);
  } finally {
    keplerSetMeta("workNetwork", null);
    for (const r of readRounds({ limit: 200 })) updateRound(r.id, { state: "quiet" });
  }
});

test("a survey that set up no signal does not lock the next one out: a pass over none reaches nothing, yet that is no blindness", async () => {
  for (const s of readSignals()) if (s.state !== "retired") updateSignalState(s.id, "retired");
  for (const r of readRounds({ limit: 200 })) updateRound(r.id, { state: "quiet" });
  const now = Date.now() + 4 * 3600_000; // past the retry wait of the surveys before
  setMeta("reachedAt", null); // never reached: no signal to reach
  setMeta("surveyRequested", true);
  assert.equal(overview({}, { brief: true, now }).status.signals, 0);
  const started = [];
  const start = async (kind, trigger) => { started.push(kind); return insertRound({ kind, trigger, runId: null }); };
  const r = await tick({}, { now, start, sessionFactory: () => stubSession({}), readingTools: async () => tools(), background: false, quota: () => null });
  assert.deepEqual([r.outcome, started], ["survey-started", ["survey"]]);
  for (const x of readRounds({ limit: 200 })) updateRound(x.id, { state: "quiet" });
});

test("an answer whose fact could not be stored — the embedding service timed out — is not lost: the next tick stores it, once", async (t) => {
  // The embedding service is stubbed here: down first, then back.
  const { default: axios } = await import("axios");
  const { default: db } = await import("../../../../core/db/connection.js");
  const post = axios.post;
  t.after(() => { axios.post = post; });
  t.mock.method(console, "warn", () => {});
  const id = insertRound({ kind: "outlier", trigger: {}, runId: null });
  updateRound(id, { state: "alerted", verdictJson: JSON.stringify({ ...verdict, title: "Disk full in region Z" }) });
  axios.post = async () => { throw new Error("timeout of 10000ms exceeded"); };
  await assert.rejects(answered(id, "Real problem: the disk ran full"), /Embedding provider unavailable/);
  assert.equal(getRound(id).answer, "right"); // the answer holds: no card asks again
  const facts = () => db.prepare("SELECT content FROM memories WHERE source = 'oncall' AND source_context LIKE ?").all(`%"round ${id}"%`).map((r) => r.content);
  assert.deepEqual(facts(), []);

  const vector = Array.from({ length: 512 }, (_, i) => (i === 11 ? 1 : 0));
  axios.post = async (_url, body) => ({ data: { data: body.input.map(() => ({ embedding: vector })) } });
  const deps = { now: Date.now() + 2 * 60_000, start: async () => 0, sessionFactory: () => stubSession({}), readingTools: async () => tools(), background: false, quota: () => null };
  await tick({}, deps);
  assert.equal(facts().length, 1);
  assert.match(facts()[0], /: Disk full in region Z — billing-service fails with IOException\. Alex: a real problem: the disk ran full\.$/);
  await tick({}, deps);
  assert.equal(facts().length, 1);
});

test("a round knows which earlier findings the owner got: one kept back while they are away, or too unsure, is not told", () => {
  const at = { createdAt: "2026-12-23T07:00:00Z", kind: "outlier" };
  const promptAfter = (state, v = {}) => roundPrompt({ morning: true }, { earlier: [{ ...at, state, verdict: { ...verdict, ...v } }] });
  for (const state of ["alerted", "held"]) assert.match(promptAfter(state), /07:00Z outlier: alerted "Disk full"/);
  for (const state of ["kept", "quiet"]) {
    const p = promptAfter(state, { confidence: "medium" });
    assert.match(p, /07:00Z outlier: found "Disk full" \(medium confidence\), the owner was NOT told/);
    assert.doesNotMatch(p, /alerted "Disk full"/);
  }
  assert.match(promptAfter("quiet", { alert: false }), /07:00Z outlier: nothing/);
  assert.match(promptAfter("kept"), /they were not told is still open: raise it once/);
});

test("the newest answer archives the earlier lesson of its own scope only: one region's stands when another's comes", async (t) => {
  // The rounds word a scope's detail in parentheses anew each time; its words before hold.
  const { default: axios } = await import("axios");
  const { default: db } = await import("../../../../core/db/connection.js");
  const post = axios.post;
  t.after(() => { axios.post = post; });
  const vector = Array.from({ length: 512 }, (_, i) => (i === 23 ? 1 : 0)); // every fact here alike
  axios.post = async (_url, body) => ({ data: { data: body.input.map(() => ({ embedding: vector })) } });
  const answer = async (scope, title, message) => {
    const id = insertRound({ kind: "change", trigger: { outliers: [] }, runId: null });
    updateRound(id, { state: "alerted", verdictJson: JSON.stringify({ ...verdict, scope, title, message }) });
    await answered(id, "Real problem: by hand, without a deployment");
    return () => db.prepare("SELECT id, archived_at AS archivedAt, stale_reason AS why FROM memories WHERE source = 'oncall' AND source_context LIKE ?").get(`%"round ${id}"%`);
  };
  const eu = await answer("eu base layer (rg-base-eu)", "EU base storage opened to the network by hand", "Open since 08:58Z.");
  const us = await answer("us, base layer (rg-base-us-east-x1)", "US base storage opened to the network by hand", "Open since 12:21Z.");
  assert.ok(us(), "the US answer kept");
  assert.equal(eu().archivedAt, null, "the EU lesson stands");

  const euAgain = await answer("eu, base layer (rg-base-eu-west-k2)", "EU base storage opened to the network by hand again", "Open since 09:19Z.");
  assert.equal(eu().why, `Superseded by #${euAgain().id}`);
  assert.equal(us().archivedAt, null, "the US lesson stands");
});

test("a round finishes when its run ended, not when the first tick after a sleep finds it", async () => {
  // The machine may sleep between a run's end and the next tick: the round ends when its run did.
  const { default: db } = await import("../../../../core/db/connection.js");
  for (const r of readRounds({ state: "running", limit: 200 })) updateRound(r.id, { state: "quiet" });
  const ended = run(json({ ...verdict, alert: false, confidence: "low" }));
  db.prepare("UPDATE session_runs SET updatedAt = ? WHERE id = ?").run("2026-11-08T06:14:03.075Z", ended);
  const id = insertRound({ kind: "morning", trigger: { morning: true }, runId: ended });
  await followRounds({ sessionFactory: () => stubSession({}) });
  assert.equal(getRound(id).state, "quiet");
  assert.equal(getRound(id).finishedAt, "2026-11-08T06:14:03.075Z");
});

test("the card speaks the owner's language, and its own words are read back as the answers they stand for", () => {
  const id = getConfig().identity;
  try {
    for (const language of ["en", "de"]) {
      getConfig().identity = { ...id, language };
      assert.deepEqual(options().map((o) => readAnswer(o).answer), ["right", "ok", "wrong", "ignore"], language);
      assert.match(alertText(verdict), /region-a: Disk full\nbilling-service fails with IOException\.\n.+: the data disk of billing-01$/);
    }
    assert.notEqual(alertText(verdict), (getConfig().identity = { ...id, language: "en" }, alertText(verdict)));
  } finally {
    getConfig().identity = id;
  }
});

test("the module belongs to the watchdog plugin: the brain cycle leaves it out, and it runs only while the plugin is active", async () => {
  const { getModules, moduleConfig, runPluginModule } = await import("../../../scheduler.js");
  const entry = (await getModules()).onCall;
  assert.equal(entry.impl.plugin, "watchdog");
  // Plugins are not activated under node --test: the watchdog is off, so its module has no config and its task does nothing.
  assert.equal(moduleConfig(entry), null);
  const { listBrainRuns } = await import("../../../store.js");
  const before = listBrainRuns({ module: "onCall", limit: 500 }).length;
  await runPluginModule("onCall");
  assert.equal(listBrainRuns({ module: "onCall", limit: 500 }).length, before);
  await assert.rejects(runPluginModule("reflection"), /no plugin's brain module/);
});

test("where the rounds run — one of Copilot's models, or a Claude model while background work is on Copilot — sets the plan and the budget's unit", async () => {
  const asked = [];
  const quota = (agent) => { asked.push(agent); return null; };
  const tickDeps = { start: async () => null, sessionFactory: () => stubSession({}), readingTools: async () => tools(), background: false, quota };
  await tick({ model: "copilot:gpt-5.2" }, tickDeps);
  await tick({ model: "claude-sonnet-5-5" }, tickDeps);
  assert.equal(getMeta("budget").unit, undefined); // dollars
  const cfg = getConfig(), llm = cfg.llm;
  cfg.llm = { ...llm, backgroundProvider: "copilot" };
  try { await tick({ model: "claude-sonnet-5-5" }, tickDeps); } finally { cfg.llm = llm; }
  assert.equal(getMeta("budget").unit, "requests");
  assert.deepEqual(asked, ["copilot", "claude", "copilot"]);
  for (const r of readRounds({ limit: 100 })) updateRound(r.id, { state: "quiet" });
});
