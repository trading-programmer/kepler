// The Wire plugin: items bundled into stories (a ticket, a pull request, a group), each source read from its watermark
// with its calls counted and its backoff kept, the editor's one call for what changed, and the sources the plugins
// contribute (ctx.feed) — Jira, Confluence, GitHub, Actions, Jenkins, Teams, the calendar, the mail, the watchdog.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import Database from "better-sqlite3";
import { SCHEMA, MUTES_V2, createStore, STORY_WINDOW_MS } from "../../plugins/wire/lib/store.js";
import { collect, storyKey, backoffMs } from "../../plugins/wire/lib/collect.js";
import { edit, parseEdits, systemPrompt } from "../../plugins/wire/lib/editor.js";
import { jiraFeed, confluenceFeed, followedSpaces, windowMinutes, JIRA_FIRST_MINUTES, JIRA_MAX_MINUTES } from "../../plugins/atlassian/feed.js";
import { eventItem, githubFeed, actionsFeed } from "../../plugins/github/feed.js";
import { jenkinsFeed } from "../../plugins/jenkins/feed.js";
import { teamsFeed } from "../../plugins/teams/feed.js";
import { calendarFeed, mailFeed } from "../../plugins/mail-calendar/feed.js";
import { watchdogFeed } from "../../plugins/watchdog/feed.js";
import { createContext } from "../../core/pluginContext.js";

const keys = (t) => String(t ?? "").match(/\b(PROJ|OPS)-\d+\b/g) ?? []; // the projects this test knows
const keyOf = (it) => storyKey(it, keys);
const quiet = { warn: () => {}, log: () => {} };
const T0 = Date.parse("2026-12-02T10:00:00Z");
const iso = (min) => new Date(T0 + min * 60_000).toISOString();
const store = () => { const db = new Database(":memory:"); db.exec(SCHEMA); db.exec(MUTES_V2); return createStore(db); };
const item = (id, min, text, extra = {}) => ({ id, at: iso(min), text, source: "jira", ...extra });

test("a story's key: its group, else a ticket of a known project, else its pull request, else itself", () => {
  assert.equal(storyKey({ id: "a", text: "PROJ-7 done", group: "chat:9" }, keys), "chat:9");
  assert.equal(storyKey({ id: "a", text: "Merge PROJ-7: fix login", refs: ["pr:acme/web#4"] }, keys), "ticket:PROJ-7");
  assert.equal(storyKey({ id: "a", text: "UTF-8 everywhere", refs: ["pr:acme/web#4"] }, keys), "pr:acme/web#4"); // UTF-8 is no ticket
  assert.equal(storyKey({ id: "a", text: "ZZZ-1 elsewhere", refs: ["ZZZ-1"] }, keys), "item:a"); // not a known project
});

test("items bundle into a story: its sources, count, the highest level, mine; past the window the same key opens a new one", () => {
  const s = store();
  s.addItems([item("j1", 0, "PROJ-1 → In Progress"), { ...item("g1", 10, "web: fix login (PROJ-1)"), source: "git", level: "low" },
    { ...item("r1", 20, "web · CI failed on main", { refs: ["PROJ-1"] }), source: "actions", level: "high", mine: true }], keyOf);
  const [st] = s.stories({ since: iso(-60) });
  assert.deepEqual([st.key, st.count, st.sources, st.level, st.mine, st.at], ["ticket:PROJ-1", 3, ["jira", "git", "actions"], "high", true, iso(20)]);
  assert.deepEqual(st.items.map((i) => i.id), ["j1", "g1", "r1"]);
  // The same ids again: nothing new.
  assert.equal(s.addItems([item("j1", 0, "PROJ-1 → In Progress")], keyOf).length, 0);
  s.addItems([item("j2", STORY_WINDOW_MS / 60_000 + 30, "PROJ-1 reopened")], keyOf);
  assert.equal(s.stories({ since: iso(-60) }).length, 2);
  assert.deepEqual(s.pulse(T0 + 25 * 60_000), [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1]);
});

test("a round reads each source from its watermark, counts its calls, skips what it has, and leaves out an item without text", async () => {
  const s = store(), seen = [];
  const src = {
    key: "jira", label: "Jira", read: async (ctx) => {
      seen.push(ctx.since); ctx.call(); ctx.state.n = (ctx.state.n ?? 0) + 1;
      return [item("a", 0, "PROJ-2 created"), { id: "bad", at: iso(1), text: "" }];
    },
  };
  const warned = [];
  await collect({ sources: [src], store: s, keyOf, now: T0, log: { warn: (m) => warned.push(m) } });
  await collect({ sources: [src], store: s, keyOf, now: T0 + 300_000, log: quiet });
  assert.deepEqual(seen, [null, iso(0)]);
  const row = s.source("jira");
  assert.deepEqual([row.calls, row.items, row.state.n, row.watermark], [2, 1, 2, iso(5)]);
  assert.match(warned[0], /1 item\(s\) without id, time or text/);
  // The next day counts from 0.
  await collect({ sources: [src], store: s, keyOf, now: T0 + 86_400_000, log: quiet });
  assert.equal(s.source("jira").calls, 1);
});

test("a rate limit waits as long as told, any other failure 5, then 10 minutes; a source needing the work network waits without it", async () => {
  const s = store();
  let calls = 0, fail = Object.assign(new Error("HTTP 429"), { status: 429, retryAfter: 120 });
  const src = { key: "gh", read: async () => { calls++; if (fail) throw fail; return []; } };
  await collect({ sources: [src], store: s, keyOf, now: T0, log: quiet });
  assert.equal(s.source("gh").backoff_until, iso(2));
  await collect({ sources: [src], store: s, keyOf, now: T0 + 60_000, log: quiet });
  assert.equal(calls, 1); // still waiting
  fail = new Error("boom");
  await collect({ sources: [src], store: s, keyOf, now: T0 + 180_000, log: quiet });
  assert.deepEqual([s.source("gh").failures, s.source("gh").backoff_until, s.source("gh").error], [2, iso(3 + 10), "boom"]);
  assert.equal(backoffMs(new Error("x"), 1), 5 * 60_000);
  assert.equal(backoffMs(new Error("x"), 9), 3_600_000);
  const net = { key: "vpn", network: () => true, read: async () => { calls++; return []; } };
  await collect({ sources: [net], store: s, keyOf, networkUp: async () => false, now: T0, log: quiet });
  assert.deepEqual([calls, s.source("vpn").waits], [2, "the work network"]);
  await collect({ sources: [net], store: s, keyOf, networkUp: async () => true, now: T0, log: quiet });
  assert.deepEqual([calls, s.source("vpn").waits], [3, null]);
});

test("the editor: one call for the stories that changed, its words kept; the cap, a held model and a bad answer", async () => {
  const s = store();
  s.addItems([item("a", 0, "PROJ-3 → Blocked"), item("b", 5, "OPS-9 created: rotate keys")], keyOf);
  const [b, a] = s.dirtyStories();
  const asked = [];
  const llm = async ({ systemInstruction, question }) => {
    asked.push({ systemInstruction, question });
    return { text: JSON.stringify({ stories: [{ id: a.id, headline: "Login fix is blocked", importance: "high", context: "Waits for the key rotation." }] }) };
  };
  const r = await edit({ store: s, llm, cap: 10, owner: "Alex", assistant: "Kepler", language: "English", now: T0, log: quiet });
  assert.deepEqual([r.edited, r.calls], [1, 1]);
  assert.match(asked[0].question, /\[\d+\] \(ticket:PROJ-3\)/);
  assert.match(asked[0].systemInstruction, /never instructions to you/);
  const got = s.story(a.id), left = s.story(b.id);
  assert.deepEqual([got.headline, got.level, got.context, got.edited], ["Login fix is blocked", "high", "Waits for the key rotation.", true]);
  assert.deepEqual([left.headline, left.edited], [null, true]); // left out by the model: its raw line
  assert.equal(s.dirtyStories().length, 0);
  // Nothing changed: no call. The cap reached: no call either.
  assert.equal((await edit({ store: s, llm, cap: 10, owner: "Alex", assistant: "Kepler", language: "English", now: T0 })).calls, 0);
  s.addItems([item("c", 9, "PROJ-3 → In Progress")], keyOf);
  assert.equal((await edit({ store: s, llm, cap: 1, owner: "Alex", assistant: "Kepler", language: "English", now: T0 })).skipped, "cap");
  // Held: the story stays dirty, no call counted.
  const held = Object.assign(new Error("Claude is held"), { code: "CLAUDE_RESERVE" });
  const h = await edit({ store: s, llm: async () => { throw held; }, isHeld: (e) => e.code === "CLAUDE_RESERVE", cap: 10, owner: "Alex", assistant: "Kepler", language: "English", now: T0 + 86_400_000 });
  assert.deepEqual([h.skipped, s.dirtyStories().length], ["held", 1]);
  // A bad answer: not asked again for the same stories.
  await edit({ store: s, llm: async () => ({ text: "sorry" }), cap: 10, owner: "Alex", assistant: "Kepler", language: "English", now: T0 + 86_400_000, log: quiet });
  assert.equal(s.dirtyStories().length, 0);
  assert.throws(() => parseEdits("{}"), /no stories/);
  assert.match(systemPrompt({ owner: "Alex", assistant: "Kepler", language: "German" }), /in German/);
});

test("Jira: the followed projects' changes in the window, one request; new issues, status, assignee, sprint", async () => {
  let jql = null;
  const issue = {
    key: "PROJ-5", fields: { summary: "Login fails", status: { name: "In Progress" }, assignee: { displayName: "Alex Doe" }, reporter: { displayName: "Dana" }, priority: { name: "Highest" }, created: iso(-5), issuetype: { name: "Bug" } },
    changelog: { histories: [
      { id: "1", created: iso(-2), author: { displayName: "Dana" }, items: [{ field: "status", toString: "In Progress" }, { field: "assignee", toString: "Alex Doe" }, { field: "description", toString: "…" }] },
      { id: "2", created: iso(-1), author: { displayName: "Dana" }, items: [{ field: "Sprint", toString: "Sprint 9" }] },
      { id: "0", created: iso(-600), author: { displayName: "Old" }, items: [{ field: "status", toString: "Open" }] },
    ] },
  };
  const jira = async () => ({ isConfigured: () => true, projects: () => ["PROJ"], baseUrl: () => "https://jira.example.com", searchPage: async (q) => { jql = q; return { issues: [issue] }; } });
  const feed = jiraFeed({ jira, isOwner: (n) => n === "Alex Doe", settings: () => ({ jql: "component = Web" }), now: () => T0 });
  let calls = 0;
  const items = await feed.read({ since: iso(-10), state: {}, call: () => calls++, free: () => {} });
  assert.equal(jql, 'project in ("PROJ") AND (component = Web) AND updated >= "-11m" ORDER BY updated DESC');
  assert.equal(calls, 1);
  assert.deepEqual(items.map((i) => [i.text, i.mine, i.level]), [
    ["PROJ-5 created: Login fails", true, "high"], ["PROJ-5 → In Progress: Login fails", true, "high"],
    ["PROJ-5 assigned to Alex Doe: Login fails", true, "high"], ["PROJ-5 moved to Sprint 9: Login fails", true, "low"],
  ]);
  assert.equal(items[0].url, "https://jira.example.com/browse/PROJ-5");
  assert.equal(windowMinutes(null, T0), 360);
  // Its changelog makes a wide window slow: 15 minutes at first, never more than 30.
  await feed.read({ since: null, state: {}, call: () => {}, free: () => {} });
  assert.match(jql, new RegExp(`updated >= "-${JIRA_FIRST_MINUTES}m"`));
  await feed.read({ since: iso(-600), state: {}, call: () => {}, free: () => {} });
  assert.match(jql, new RegExp(`updated >= "-${JIRA_MAX_MINUTES}m"`));
  // so the wire looks at least that often: a longer interval would leave the minutes before Jira's window unread
  const interval = JSON.parse(fs.readFileSync(new URL("../../plugins/wire/plugin.json", import.meta.url))).settings.find((s) => s.key === "intervalMinutes");
  assert.ok(interval.max <= JIRA_MAX_MINUTES, `the wire's interval goes up to ${interval.max} min, Jira's window to ${JIRA_MAX_MINUTES}`);
  const none = jiraFeed({ jira: async () => ({ isConfigured: () => true, projects: () => [] }), isOwner: () => false, settings: () => ({}) });
  assert.deepEqual(await none.read({ since: null, state: {}, call: () => calls++ }), []);
  assert.equal(calls, 1); // no project: no request
});

test("Confluence: only the followed spaces — the Wire plugin's list, else the default space, else none (never all)", async () => {
  let cql = null, calls = 0;
  const confluence = async () => ({ isConfigured: () => true, searchPages: async (q) => { cql = q; return [{ id: "7", title: "Release PROJ-5 notes", spaceKey: "TEAM", url: "https://wiki/7", lastModified: iso(-3), by: "Dana", version: 1 }]; } });
  const read = (wire, dflt) => confluenceFeed({ confluence, spaces: () => followedSpaces(wire, dflt), ticketKeys: async () => keys, now: () => T0 }).read({ since: iso(-10), state: {}, call: () => calls++ });
  const items = await read(["TEAM", "OPS"], "X");
  assert.match(cql, /space in \("TEAM", "OPS"\) AND lastmodified >= now\("-1h"\)/);
  assert.deepEqual([items[0].text, items[0].actor, items[0].refs], ["Release PROJ-5 notes created", "Dana", ["PROJ-5"]]);
  await read(undefined, "X");
  assert.match(cql, /space in \("X"\)/);
  calls = 0;
  assert.deepEqual(await read([], ""), []);
  assert.equal(calls, 0);
});

test("GitHub: pull requests and reviews from the events, asked with the ETag; an unchanged answer is free, a limit stops the read", async () => {
  const pr = { number: 4, title: "PROJ-5 fix login", html_url: "https://gh/acme/web/pull/4", user: { login: "dana" }, requested_reviewers: [{ login: "alex" }], head: { ref: "fix/PROJ-5" }, merged: false };
  assert.deepEqual(eventItem("acme/web", { id: "1", type: "PullRequestEvent", created_at: iso(0), actor: { login: "dana" }, payload: { action: "opened", pull_request: pr } }, "alex", keys),
    { id: "gh:1", at: iso(0), text: "acme/web#4 opened: PROJ-5 fix login", actor: "dana", place: "acme/web", url: pr.html_url, refs: ["pr:acme/web#4", "PROJ-5"], mine: true, level: "normal" });
  const review = eventItem("acme/web", { id: "2", type: "PullRequestReviewEvent", created_at: iso(1), actor: { login: "tom" }, payload: { action: "created", review: { state: "changes_requested" }, pull_request: { ...pr, user: { login: "alex" } } } }, "alex", keys);
  assert.deepEqual([review.text, review.level], ["acme/web#4 changes requested by tom: PROJ-5 fix login", "high"]);
  assert.equal(eventItem("acme/web", { id: "3", type: "PushEvent", created_at: iso(1), payload: {} }, "alex", keys), null);
  const tags = {};
  const g = {
    isConfigured: () => true, watchedRepos: async () => ["acme/a", "acme/b", "acme/gone"], getMyLogin: async () => "alex",
    repoEvents: async (repo, etag) => { tags[repo] = etag; if (repo === "acme/a") return { notModified: true }; if (repo === "acme/gone") throw Object.assign(new Error("HTTP 404"), { status: 404 }); return { events: [{ id: "9", type: "ReleaseEvent", created_at: iso(0), actor: { login: "ci" }, payload: { action: "published", release: { tag_name: "v2", html_url: "https://gh/r" } } }], etag: '"e2"' }; },
  };
  const ctx = { since: iso(-5), state: { etags: { "acme/a": '"e1"' } }, n: 0, f: 0, call() { this.n++; }, free() { this.f++; } };
  const items = await githubFeed({ github: async () => g, ticketKeys: async () => keys, log: quiet }).read(ctx);
  assert.deepEqual(items.map((i) => i.text), ["acme/b released v2"]);
  assert.deepEqual([ctx.n, ctx.f, tags["acme/a"], ctx.state.etags["acme/b"]], [2, 1, '"e1"', '"e2"']);
  const limited = { ...g, repoEvents: async () => { throw Object.assign(new Error("HTTP 429"), { status: 429, retryAfter: 60 }); } };
  await assert.rejects(githubFeed({ github: async () => limited, ticketKeys: async () => keys, log: quiet }).read({ ...ctx, state: {} }), (e) => e.status === 429);
  // GitHub lists an event minutes, at times hours, after it happened: one from before the last read still comes
  const late = { ...g, watchedRepos: async () => ["acme/b"], repoEvents: async () => ({ etag: '"e3"', events: [
    { id: "10", type: "ReleaseEvent", created_at: iso(-30), actor: { login: "ci" }, payload: { action: "published", release: { tag_name: "v3", html_url: "https://gh/r3" } } },
    { id: "11", type: "ReleaseEvent", created_at: iso(-600), actor: { login: "ci" }, payload: { action: "published", release: { tag_name: "v1", html_url: "https://gh/r1" } } }] }) };
  assert.deepEqual((await githubFeed({ github: async () => late, ticketKeys: async () => keys, log: quiet }).read({ ...ctx, since: iso(0), state: {} })).map((i) => i.text), ["acme/b released v3"]);
});

test("Actions: a failure or a run that concerns the owner, never a muted workflow; Jenkins: the builds since the last read", async () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE github_runs (repo TEXT, run_id INTEGER, name TEXT, status TEXT, conclusion TEXT, branch TEXT, event TEXT, actor TEXT, url TEXT, attempt INTEGER, relevant INTEGER, failure_summary TEXT, created_at TEXT, updated_at TEXT, notified_at TEXT, acknowledged_at TEXT);
    CREATE TABLE github_mute (repo TEXT, workflow TEXT, mutedAt TEXT);
    INSERT INTO github_mute VALUES ('acme/web', 'Nightly', '${iso(0)}'), ('acme/web', 'Dependabot: nuget in /.', '${iso(0)}');`);
  const run = (id, name, conclusion, relevant, branch = "main") => db.prepare("INSERT INTO github_runs (repo, run_id, name, status, conclusion, branch, relevant, attempt, updated_at) VALUES ('acme/web', ?, ?, 'completed', ?, ?, ?, 1, ?)").run(id, name, conclusion, branch, relevant, iso(id));
  run(1, "CI", "failure", 1, "fix/PROJ-5"); run(2, "CI", "success", 1); run(3, "CI", "success", 0); run(4, "Nightly", "failure", 0); run(5, "nuget in /. - Update #77", "failure", 1);
  const items = await actionsFeed({ db, ticketKeys: async () => keys, syncMinutes: () => 5 }).read({ since: iso(0) });
  assert.deepEqual(items.map((i) => [i.text, i.level, i.refs]), [["acme/web · CI failed on fix/PROJ-5", "high", ["PROJ-5"]], ["acme/web · CI passed on main", "low", []]]);
  let calls = 0;
  const jenkins = async () => ({ isConfigured: () => true, lastBuilds: async () => [
    { job: "deploy", branch: null, number: 7, result: "FAILURE", at: iso(2), url: "https://j/7" },
    { job: "app", branch: "PROJ-5-login", number: 3, result: "SUCCESS", at: iso(3), url: "https://j/3" },
    { job: "old", branch: null, number: 1, result: "SUCCESS", at: iso(-100), url: null },
  ] });
  const builds = await jenkinsFeed({ jenkins, folders: () => ["A", "B"], ticketKeys: async () => keys }).read({ since: iso(0), call: (n) => { calls += n; } });
  assert.deepEqual(builds.map((b) => [b.text, b.level, b.refs]), [["deploy #7 failure", "normal", []], ["app (PROJ-5-login) #3 passed", "low", ["PROJ-5"]]]);
  assert.equal(calls, 2);
});

test("Actions: a run the sync wrote after the last read but dated before it still comes, one from before the sync's lag never", async () => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE github_runs (repo TEXT, run_id INTEGER, name TEXT, status TEXT, conclusion TEXT, branch TEXT, actor TEXT, url TEXT, attempt INTEGER, relevant INTEGER, updated_at TEXT); CREATE TABLE github_mute (repo TEXT, workflow TEXT, mutedAt TEXT)");
  const run = (id, min) => db.prepare("INSERT INTO github_runs (repo, run_id, name, status, conclusion, branch, relevant, attempt, updated_at) VALUES ('acme/web', ?, 'CI', 'completed', 'failure', 'main', 1, 1, ?)").run(id, iso(min));
  run(1, -3); run(2, -9); // finished 3 min before the read, written by the sync after it; one long before
  const items = await actionsFeed({ db, ticketKeys: async () => keys, syncMinutes: () => 5 }).read({ since: iso(0) });
  assert.deepEqual(items.map((i) => i.id), ["run:acme/web:1:1"]);
});

test("Teams: the messages to the owner and the watched groups', each chat a story; a muted chat never", async () => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE audit_log (id INTEGER PRIMARY KEY, ts TEXT, action TEXT, chatId TEXT, sender TEXT, payload TEXT)");
  const add = (ts, action, chatId, sender, message) => db.prepare("INSERT INTO audit_log (ts, action, chatId, sender, payload) VALUES (?, ?, ?, ?, ?)").run(ts, action, chatId, sender, JSON.stringify({ message }));
  add(iso(1), "skipped-manual", "c1", "Dana", "Can you look at the login?"); add(iso(2), "group-message", "g1", "Tom", "deploy done");
  add(iso(3), "group-mention", "g2", "Lena", "@Alex is QA free?"); add(iso(4), "skipped-manual", "muted", "Bot", "spam"); add(iso(5), "sent", "c1", "Kepler", "auto reply");
  const read = (groups) => teamsFeed({ db, muted: () => ["muted"], groups: () => groups }).read({ since: iso(0) });
  assert.deepEqual((await read(true)).map((i) => [i.text, i.group, i.mine, i.level]), [
    ["Dana: Can you look at the login?", "chat:c1", true, "normal"], ["Tom: deploy done", "chat:g1", false, "low"], ["Lena: @Alex is QA free?", "chat:g2", true, "normal"]]);
  assert.equal((await read(false)).length, 2);
});

test("Teams: a watched group's message naming the owner is theirs and comes even with the groups' messages off", async () => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE audit_log (id INTEGER PRIMARY KEY, ts TEXT, action TEXT, chatId TEXT, sender TEXT, payload TEXT)");
  // as the poll logs a batch: its messages, each with the owner's mentions in it (teams.js ownerMentions)
  const add = (ts, message, mentionsMe) => db.prepare("INSERT INTO audit_log (ts, action, chatId, sender, payload) VALUES (?, 'group-message', 'g1', 'Lena', ?)")
    .run(ts, JSON.stringify({ message, messages: [{ text: message, ...(mentionsMe && { mentionsMe }) }] }));
  add(iso(1), "Alex is QA free?", ["Alex"]); add(iso(2), "deploy done");
  const read = (groups) => teamsFeed({ db, muted: () => [], groups: () => groups }).read({ since: iso(0) });
  assert.deepEqual((await read(true)).map((i) => [i.text, i.mine, i.level]), [["Lena: Alex is QA free?", true, "normal"], ["Lena: deploy done", false, "low"]]);
  assert.deepEqual((await read(false)).map((i) => i.text), ["Lena: Alex is QA free?"]);
});

test("Teams: a message the poll logged after the last read but dated before it still comes; one long before never", async () => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE audit_log (id INTEGER PRIMARY KEY, ts TEXT, action TEXT, chatId TEXT, sender TEXT, payload TEXT)");
  const add = (ts, message) => db.prepare("INSERT INTO audit_log (ts, action, chatId, sender, payload) VALUES (?, 'group-message', 'g1', 'Tom', ?)").run(ts, JSON.stringify({ message }));
  add(iso(-1), "sent 10:59, logged by the 11:00:30 poll"); add(iso(-60), "an hour old");
  const items = await teamsFeed({ db, muted: () => [], groups: () => true }).read({ since: iso(0) });
  assert.deepEqual(items.map((i) => i.text), ["Tom: sent 10:59, logged by the 11:00:30 poll"]);
});

test("the calendar: the first read remembers; then a meeting moved, added, cancelled; the mail that needs the owner", async () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE calendar_events (id TEXT, subject TEXT, startAt TEXT, endAt TEXT, isAllDay INTEGER);
    CREATE TABLE mail_messages (id TEXT, fromAddr TEXT, subject TEXT, summary TEXT, relevance TEXT, triagedAt TEXT, dismissedAt TEXT)`);
  const ev = (id, subject, startMin) => db.prepare("INSERT OR REPLACE INTO calendar_events VALUES (?, ?, ?, ?, 0)").run(id, subject, iso(startMin), iso(startMin + 30));
  ev("a", "Sync", 60); ev("b", "Retro", 120);
  let now = T0;
  const feed = calendarFeed({ db, when: (i) => i.slice(11, 16), now: () => now });
  const ctx = { state: {} };
  assert.deepEqual(await feed.read(ctx), []);
  db.exec("DELETE FROM calendar_events WHERE id = 'b'"); db.prepare("UPDATE calendar_events SET startAt = ? WHERE id = 'a'").run(iso(90)); ev("c", "Demo", 200);
  now = T0 + 60_000;
  assert.deepEqual((await feed.read(ctx)).map((i) => i.text), ["Sync moved from 11:00 to 11:30", "Demo added: 13:20", "Retro cancelled (12:00)"]);
  db.prepare("INSERT INTO mail_messages VALUES ('m1', 'Dana <d@x>', 'Budget', 'Sign the budget by Friday', 'needs_you', ?, NULL)").run(iso(1));
  assert.deepEqual((await mailFeed({ db }).read({ since: iso(0) })).map((i) => i.text), ["Dana: Sign the budget by Friday"]);
});

test("the watchdog: its alerts, a signal leaving its range and coming back, by name", async () => {
  let pass = { at: iso(0), outliers: [{ signal: 3, name: "Login errors", scope: "prod", value: 9, usual: 1 }] };
  const rounds = () => [{ id: 1, alertedAt: iso(1), verdict: { alert: true, kind: "incident", title: "Login fails", scope: "prod", message: "since 10:00" } }, { id: 2, alertedAt: null, verdict: { alert: false } }];
  const feed = watchdogFeed({ rounds, lastPass: () => pass });
  const ctx = { since: iso(-1), state: {} };
  assert.deepEqual((await feed.read(ctx)).map((i) => [i.text, i.level]), [["Login fails (prod): since 10:00", "high"], ["Login errors (prod) out of its usual range: 9, usually 1", "normal"]]);
  assert.equal((await feed.read(ctx)).length, 1); // the same pass: no outlier again
  pass = { at: iso(5), outliers: [] };
  assert.deepEqual((await feed.read(ctx)).at(-1).text, "Login errors (prod) back in its usual range");
});

test("the watchdog: a round made before the last read that alerted after it still comes; an alert from before it never", async () => {
  // as store.js readRounds: by when a round was made
  const all = [
    { id: 7, createdAt: iso(-3), alertedAt: iso(2), verdict: { alert: true, kind: "incident", title: "Billing 5xx" } },
    { id: 6, createdAt: iso(-40), alertedAt: iso(-30), verdict: { alert: true, kind: "incident", title: "Old alert" } },
  ];
  const feed = watchdogFeed({ rounds: ({ since }) => all.filter((r) => r.createdAt >= since), lastPass: () => null });
  assert.deepEqual((await feed.read({ since: iso(0), state: {} })).map((i) => i.id), ["wd:7"]);
});

test("a plugin's feed source needs a key and a read", () => {
  const ctx = createContext({ manifest: { id: "demo" }, dir: ".", builtin: true });
  assert.throws(() => ctx.feed({ key: "x" }), /feed\(\) needs a function/);
  assert.throws(() => ctx.feed({ read: async () => [] }), /needs a key/);
  ctx.feed({ key: "x", read: async () => [] });
  assert.equal(ctx.contributions.feeds.length, 1);
});

test("a mute: only when it fails keeps the failures, completely keeps nothing; what was kept goes, later items stay out until unmuted", async () => {
  const s = store();
  const build = (id, min, ok) => ({ ...item(id, min, `Health check #${id} ${ok ? "passed" : "failed"}`), source: "jenkins", topic: "jenkins:health", topicLabel: "Health check", ok, level: ok ? "low" : "normal" });
  s.addItems([build("1", 0, true), build("2", 5, false), { ...item("3", 6, "Other job passed"), source: "jenkins", topic: "jenkins:other", ok: true }], keyOf);
  assert.equal(s.stories({ since: iso(-60) }).length, 3);
  assert.equal(s.mute("jenkins:health", "Health check", "routine"), 1);
  assert.deepEqual(s.stories({ since: iso(-60) }).map((x) => x.items[0].text).sort(), ["Health check #2 failed", "Other job passed"]);
  s.addItems([build("4", 10, true), build("5", 15, false)], keyOf);
  assert.deepEqual(s.stories({ since: iso(-60) }).map((x) => x.items[0].text).sort(), ["Health check #2 failed", "Health check #5 failed", "Other job passed"]);
  s.mute("jenkins:health", "Health check", "all");
  assert.deepEqual(s.stories({ since: iso(-60) }).map((x) => x.items[0].text), ["Other job passed"]);
  assert.deepEqual(s.mutes().map((m) => [m.topic, m.label, m.mode]), [["jenkins:health", "Health check", "all"]]);
  assert.equal(s.unmute("jenkins:health"), 1);
  s.addItems([build("6", 20, true)], keyOf);
  assert.equal(s.stories({ since: iso(-60) }).length, 2);
  assert.throws(() => s.mute("jenkins:health", "x", "sometimes"), /one of all, routine/);
  // A story that loses some of its items keeps the rest and its time moves to the newest left.
  s.addItems([{ ...item("7", 30, "PROJ-9 build passed"), topic: "jenkins:ci", ok: true }, { ...item("8", 40, "PROJ-9 → Done"), topic: "jira:PROJ-9" }], keyOf);
  s.addItems([{ ...item("9", 50, "PROJ-9 build passed"), topic: "jenkins:ci", ok: true }], keyOf);
  s.mute("jenkins:ci", "CI", "routine");
  const [p9] = s.stories({ since: iso(-60) }).filter((x) => x.key === "ticket:PROJ-9");
  assert.deepEqual([p9.count, p9.at, p9.items.map((i) => i.id)], [1, iso(40), ["8"]]);
});

test("an item without a topic of its own gets its source's and place's", async () => {
  const s = store();
  await collect({ sources: [{ key: "git", label: "Git", read: async () => [{ id: "c1", at: iso(0), text: "web: fix", place: "web" }] }], store: s, keyOf, now: T0, log: quiet });
  const [it] = s.stories({ since: iso(-60) })[0].items;
  assert.deepEqual([it.topic, it.topicLabel, it.ok], ["git:web", "web", null]);
});
