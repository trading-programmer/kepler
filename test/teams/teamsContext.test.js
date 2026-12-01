// What the Teams station shows beside a chat (assistant/teamsContext.js): the references a thread names, resolved through
// the atlassian and github plugins' clients while they run and plain where they do not; the context panel's sections
// from their sources, each fact with the knowledge net's trust, nothing where a source has nothing. Made-up data, stubs
// for every source.
import { test } from "node:test";
import assert from "node:assert/strict";
import { refsIn, nameKey, personStats, createRefs, assembleContext } from "../../assistant/teamsContext.js";

const quiet = { warn() {} };

test("a thread's Jira keys and pull-request links, each once", () => {
  const r = refsIn(["PROJ-142 waits on https://git.example.test/org/infra/pull/349 — see PROJ-142", "and https://git.example.test/org/infra/pull/349/files plus UTF-8"]);
  assert.deepEqual(r.keys, ["PROJ-142", "UTF-8"]);
  assert.deepEqual(r.prs, ["https://git.example.test/org/infra/pull/349"]);
});

test("a person is one person whatever the system spells: display name, directory form, git author", () => {
  assert.equal(nameKey("Dana Weber (ext.)"), nameKey("weber dana"));
  assert.equal(nameKey("Weber Dana, ENG-42"), nameKey("Dana Weber"));
  assert.equal(nameKey("Jörg Müller"), nameKey("Jorg Muller"));
  const p = personStats("Dana Weber", {
    profiles: [{ displayName: "Dana Weber", role: "Platform team" }],
    commits: [{ author: "Dana Weber" }, { author: "dana weber" }, { author: "Tom Nowak" }],
    tickets: [
      { key: "PROJ-142", title: "Queue upgrade", status: "In Progress", assignee: "Weber Dana, ENG-42" },
      { key: "PROJ-142", title: "Queue upgrade", status: "In Progress", assignee: "Dana Weber" },
      { key: "PROJ-9", title: "Old one", status: "Done", assignee: "Dana Weber" },
      { key: "PROJ-7", title: "Someone else's", status: "Open", assignee: "Tom Nowak" },
    ],
  });
  assert.deepEqual(p, { name: "Dana Weber", role: "Platform team", commitsWeek: 2, openTickets: [{ key: "PROJ-142", title: "Queue upgrade", status: "In Progress" }], openCount: 1 });
});

// The plugins as stubs: on or off, set up or not, and what they were asked.
function plugins({ jiraOn = true, jiraLive = true, githubOn = true, failJira = false } = {}) {
  const asked = { jira: [], github: [] };
  const refs = createRefs({
    jira: {
      on: () => jiraOn,
      projects: () => ["PROJ"],
      known: (keys) => keys.filter((k) => k === "PROJ-142").map((key) => ({ key, title: "Queue upgrade (synced)", status: "Open", assignee: "Dana Weber", syncedAt: "2026-11-29T00:00:00Z" })),
      live: async () => jiraLive,
      brief: async (key) => {
        asked.jira.push(key);
        if (failJira) throw new Error("VPN down");
        return key === "PROJ-142" ? { key, summary: "Upgrade the queue to 4.0", status: "In Progress", statusCategory: "indeterminate", assignee: "Dana Weber", url: "https://jira.example.test/browse/PROJ-142" } : null;
      },
    },
    github: {
      on: () => githubOn,
      live: async () => true,
      parse: async (url) => { const m = /^https:\/\/git\.example\.test\/([\w-]+\/[\w-]+)\/pull\/(\d+)$/.exec(url); return m && { repo: m[1], number: Number(m[2]) }; },
      brief: async (repo, number) => { asked.github.push(`${repo}#${number}`); return { repo, number, title: "bump the chart to 4.0.3", state: "open", draft: true, ci: { passed: 6, failed: 0, running: 0, total: 6 }, url: `https://git.example.test/${repo}/pull/${number}` }; },
    },
    log: quiet,
  });
  return { refs, asked };
}
const PR = "https://git.example.test/org/infra/pull/349";

test("plugins on: a key of a followed project and a pull request on this host, each read once and kept", async () => {
  const { refs, asked } = plugins();
  const r = await refs.resolve({ keys: ["PROJ-142", "UTF-8", "PROJ-404"], prs: [PR, "https://elsewhere.test/a/b/pull/1"] });
  assert.equal(r.jira["PROJ-142"].status, "In Progress");
  assert.equal(r.jira["PROJ-142"].from, "jira");
  assert.equal(r.jira["UTF-8"], null, "no project of the owner's: not asked");
  assert.equal(r.jira["PROJ-404"], null, "Jira has none");
  assert.equal(r.prs[PR].ci.passed, 6);
  assert.equal(r.prs["https://elsewhere.test/a/b/pull/1"], null, "another host: never asked with the token");
  await refs.resolve({ keys: ["PROJ-142", "PROJ-404"], prs: [PR] });
  assert.deepEqual(asked, { jira: ["PROJ-142", "PROJ-404"], github: ["org/infra#349"] }, "kept: a hit and a miss alike");
});

test("plugins off: plain keys and links, nothing asked", async () => {
  const { refs, asked } = plugins({ jiraOn: false, githubOn: false });
  const r = await refs.resolve({ keys: ["PROJ-142"], prs: [PR] });
  assert.deepEqual(r, { jira: { "PROJ-142": null }, prs: { [PR]: null } });
  assert.deepEqual(asked, { jira: [], github: [] });
});

test("Jira not set up, or not reachable: the sync's row stands in, marked as the sync's", async () => {
  const notSetUp = plugins({ jiraLive: false });
  const a = await notSetUp.refs.resolve({ keys: ["PROJ-142"] });
  assert.equal(a.jira["PROJ-142"].from, "sync");
  assert.equal(a.jira["PROJ-142"].title, "Queue upgrade (synced)");
  assert.deepEqual(notSetUp.asked.jira, []);
  const down = plugins({ failJira: true });
  const b = await down.refs.resolve({ keys: ["PROJ-142", "PROJ-77"] });
  assert.equal(b.jira["PROJ-142"].from, "sync");
  assert.equal(b.jira["PROJ-77"], null);
  await down.refs.resolve({ keys: ["PROJ-142"] });
  assert.equal(down.asked.jira.filter((k) => k === "PROJ-142").length, 2, "a failed read is not kept: Jira is asked again");
});

const THREAD = [
  { sender: "Dana Weber", mine: false, text: "usual update?" },
  { sender: "Bea Kraus", mine: false, text: "" },
  { sender: "Dana Weber", mine: false, text: "@Alex can you kick off the queue upgrade? PROJ-142 waits on it" },
  { sender: "owner", mine: true, text: `Running: ${PR}` },
  { sender: "Tom Nowak", mine: false, text: "queues look calm after the bump" },
];
const NOW = "2026-11-30T15:00:00.000Z";
const FACTS = [
  { id: 1, content: "The queue upgrade runs dev first, prod after 24 h.", source: "claude-code", createdAt: "2026-11-12T09:00:00Z" },
  { id: 2, content: "The last upgrade took 18 min.", source: "session", createdAt: "2026-11-03T09:00:00Z" },
  { id: 3, content: "Mirroring must be off before 4.0.", source: "chat", createdAt: "2026-10-20T09:00:00Z", check: { state: "done", answer: "false" } },
  { id: 4, content: "An old runbook link.", source: "chat", createdAt: "2026-09-01T09:00:00Z", validUntil: "2026-11-01T00:00:00Z" },
  { id: 5, content: "Pending note.", source: "claude-code", createdAt: "2026-11-01T09:00:00Z", evaluation: "needs-update" },
  { id: 6, content: "A fifth fact.", source: "chat", createdAt: "2026-11-01T09:00:00Z", confirmedAt: "2026-11-02T00:00:00Z" },
];

test("the panel with every source: the topic, facts by trust, the code, the issues mentioned, the person", async () => {
  const { refs } = plugins();
  const asked = {};
  const ctx = await assembleContext({
    chat: { isGroup: true, title: "Platform" }, thread: THREAD, insight: { topic: "Queue upgrade" }, now: NOW, log: quiet,
    sources: {
      facts: async (q) => { asked.query = q; return FACTS; },
      code: (text, keys) => { asked.code = keys; return [{ key: "code:infra/charts/queue", name: "queue chart", where: "infra/charts/queue", summary: null }]; },
      refs: (r) => refs.resolve(r),
      person: (name) => personStats(name, { profiles: [{ displayName: "Tom Nowak", role: "SRE" }], commits: [{ author: "Tom Nowak" }], tickets: [] }),
    },
  });
  assert.deepEqual(ctx.topic, { title: "Queue upgrade", about: "The topic of the last 5 messages" });
  assert.match(asked.query, /^Queue upgrade\. /);
  assert.deepEqual(ctx.facts.map((f) => [f.id, f.trust, f.said, f.source]), [
    [1, "confirmed", "confirmed", "your note"],
    [2, "plain", "unchecked", "session"],
    [3, "doubtful", "a check doubts it", "chat"],
    [5, "doubtful", "a check doubts it", "your note"],
  ], "stale left out, four at most");
  assert.deepEqual(asked.code, ["PROJ-142"], "the atlas is asked for the code of the issues mentioned");
  assert.equal(ctx.code[0].name, "queue chart");
  assert.deepEqual(ctx.mentioned.jira.map((j) => [j.key, j.status]), [["PROJ-142", "In Progress"]]);
  assert.deepEqual(ctx.mentioned.prs.map((p) => p.title), ["bump the chart to 4.0.3"]);
  assert.deepEqual(ctx.person, { name: "Tom Nowak", role: "SRE", commitsWeek: 1, openTickets: [], openCount: 0, owns: [] }, "a group's last sender");
});

test("plugins off and nothing known: the sections stay empty, a failing source is left out, nothing made up", async () => {
  const { refs } = plugins({ jiraOn: false, githubOn: false });
  const ctx = await assembleContext({
    chat: { isGroup: false, title: "Dana Weber", contactName: "Dana Weber" }, thread: THREAD, insight: null, now: NOW, log: quiet,
    sources: {
      facts: async () => { throw new Error("embeddings down"); },
      code: () => [],
      refs: (r) => refs.resolve(r),
      person: (name) => personStats(name, { profiles: [], commits: [], tickets: [] }),
    },
  });
  assert.equal(ctx.topic, null);
  assert.deepEqual(ctx.facts, []);
  assert.deepEqual(ctx.code, []);
  assert.deepEqual(ctx.mentioned, { jira: [], prs: [] });
  assert.deepEqual(ctx.person, { name: "Dana Weber", role: null, commitsWeek: 0, openTickets: [], openCount: 0, owns: [] }, "a 1:1's contact");
});
