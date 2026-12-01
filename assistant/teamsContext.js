// assistant/teamsContext.js — what the Teams station shows beside a chat (api/teamsTab.js GET /teams/context): the topic of
// its recent messages, what the knowledge net knows about it with each fact's trust, the code of the atlas it names, the
// Jira issues and pull requests mentioned with their status, and the person — a 1:1's contact, a group's last sender.
// Every source is the caller's (the route wires Kepler's own, the tests stubs); a source with nothing leaves its section
// out, nothing is made up. And the references a thread names (GET /teams/refs): Jira keys and pull requests, resolved
// through the atlassian and github plugins' clients while they run, plain text where they do not.
import { trustOf } from "./factTrust.js";

const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const JIRA_KEY = /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g;
// A pull request's address: https://host/owner/repo/pull/123 (what follows its number — /files, a fragment — aside).
const PR_LINK = /https:\/\/[^\s/<>"'`]+\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;
export const MAX_KEYS = 12, MAX_PRS = 6;

// The Jira keys and pull-request links in some texts, each once, in the order they come.
export function refsIn(texts) {
  const keys = new Set(), prs = new Set();
  for (const t of texts) {
    for (const k of String(t ?? "").match(JIRA_KEY) ?? []) keys.add(k);
    for (const u of String(t ?? "").match(PR_LINK) ?? []) prs.add(u);
  }
  return { keys: [...keys], prs: [...prs] };
}

// A person's name as names are compared here: "(ext.)" and "[X]" aside, "Last First, DEPT" as "First Last", case and
// diacritics folded, the words in any order — a Teams display name and a git author are one person.
export function nameKey(s) {
  let n = String(s ?? "").replace(/\([^)]*\)|\[[^\]]*\]/g, " ").trim();
  const dept = /^([^,]+),\s*[A-Z0-9][A-Z0-9-]*$/.exec(n);
  if (dept) n = dept[1];
  return n.normalize("NFD").replace(/\p{M}/gu, "").replace(/ł/g, "l").replace(/ß/g, "ss").toLowerCase()
    .split(/[^a-z0-9]+/).filter(Boolean).sort().join(" ");
}

const DONE = /^(done|closed|resolved|fixed|released|won'?t do|rejected|duplicate|cannot reproduce)$/i;

// A person as the panel shows them: their role (the contact profile), their commits this week and their open tickets
// where Kepler has them. profiles: [{ displayName, role }]; commits: [{ author }] of the week; tickets: [{ key, title,
// status, assignee }].
export function personStats(name, { profiles = [], commits = [], tickets = [] }) {
  const k = nameKey(name);
  if (!k) return null;
  const profile = profiles.find((p) => nameKey(p.displayName) === k) ?? null;
  const mine = (n) => nameKey(n) === k;
  const open = [...new Map(tickets.filter((t) => t.assignee && mine(t.assignee) && !DONE.test(t.status ?? "")).map((t) => [t.key, t])).values()];
  return {
    name: clip(name, 80), role: profile?.role?.trim() || null,
    commitsWeek: commits.filter((c) => c.author && mine(c.author)).length,
    openTickets: open.slice(0, 8).map((t) => ({ key: t.key, title: clip(t.title, 120), status: t.status ?? null })), openCount: open.length,
  };
}

// Jira keys and pull requests resolved, each kept a while (a miss longer: a "UTF-8" is asked once). jira: { on() — the
// atlassian plugin runs; projects() — the project keys that count (none: any); known(keys) — the syncs' rows; live() —
// Jira is set up; brief(key) — the live issue or null }; github: { on(); live(); parse(url) → { repo, number } on this
// host or null; brief(repo, number) }. Jira not set up, or a live read that fails: the syncs' row, marked as theirs.
export function createRefs({ jira, github, ttlMs = 5 * 60_000, missMs = 30 * 60_000, log = console }) {
  const kept = new Map(); // "jira:KEY" / "pr:url" → { at, ref }
  const hit = (k) => { const e = kept.get(k); return e && Date.now() - e.at < (e.ref ? ttlMs : missMs) ? e : null; };
  const keep = (k, ref) => { kept.set(k, { at: Date.now(), ref }); if (kept.size > 2000) kept.delete(kept.keys().next().value); return ref; };

  async function jiraRefs(keys) {
    const out = {};
    if (!jira?.on()) { for (const k of keys) out[k] = null; return out; }
    const projects = new Set(jira.projects());
    const want = keys.filter((k) => !projects.size || projects.has(k.split("-")[0]));
    for (const k of keys) if (!want.includes(k)) out[k] = null;
    const ask = want.filter((k) => { const e = hit(`jira:${k}`); if (e) out[k] = e.ref; return !e; });
    if (!ask.length) return out;
    const synced = new Map(jira.known(ask).map((r) => [r.key, r]));
    const fromSync = (k) => { const r = synced.get(k); return r ? { key: k, title: r.title ?? null, status: r.status ?? null, statusCategory: null, assignee: r.assignee ?? null, url: null, from: "sync", syncedAt: r.syncedAt ?? null } : null; };
    const live = await jira.live();
    await Promise.all(ask.map(async (k) => {
      if (!live) { out[k] = keep(`jira:${k}`, fromSync(k)); return; }
      try {
        const b = await jira.brief(k);
        out[k] = keep(`jira:${k}`, b && { key: b.key, title: b.summary ?? null, status: b.status ?? null, statusCategory: b.statusCategory ?? null, assignee: b.assignee ?? null, url: b.url ?? null, from: "jira" });
      } catch (e) {
        log.warn(`[teams] ${k} not read from Jira (${e.message}); the sync's row stands in`);
        out[k] = fromSync(k); // not kept: Jira is asked again next time
      }
    }));
    return out;
  }

  async function prRefs(urls) {
    const out = {};
    const live = !!github?.on() && (await github.live());
    await Promise.all(urls.map(async (u) => {
      const pr = live ? await github.parse(u) : null;
      if (!pr) { out[u] = null; return; }
      const e = hit(`pr:${u}`);
      if (e) { out[u] = e.ref; return; }
      try { out[u] = keep(`pr:${u}`, await github.brief(pr.repo, pr.number)); }
      catch (err) { log.warn(`[teams] ${pr.repo}#${pr.number} not read from GitHub: ${err.message}`); out[u] = null; }
    }));
    return out;
  }

  return {
    async resolve({ keys = [], prs = [] }) {
      const [j, p] = await Promise.all([jiraRefs([...new Set(keys)].slice(0, MAX_KEYS)), prRefs([...new Set(prs)].slice(0, MAX_PRS))]);
      return { jira: j, prs: p };
    },
  };
}

// Where a fact came from, as the panel says it.
const SOURCE = { "claude-code": "your note", session: "session", chat: "chat", jira: "Jira", mail: "mail", reflection: "reflection", factcheck: "fact check", oncall: "watchdog", delegation: "delegation", insight: "insight", profile: "profile" };
const TRUST_SAID = { confirmed: "confirmed", plain: "unchecked", doubtful: "a check doubts it" };

// The panel's data. chat: { isGroup, title, contactName }; thread: its messages oldest first ({ sender, mine, text });
// insight: the chat's read (its topic), or null; sources: { facts(query) → [{ id, content, source, createdAt,
// confirmedAt, evaluation, validUntil, check }], code(text, keys) → [{ key, name, where, summary }], refs({ keys, prs }),
// person(name) → personStats or null }. A source that throws is left out with a warning; the others stand.
export async function assembleContext({ chat, thread, insight, sources, now = new Date().toISOString(), log = console }) {
  const recent = thread.slice(-20);
  const safe = async (what, fn, empty) => {
    try { return await fn(); } catch (e) { log.warn(`[teams] context: ${what} left out — ${e.message}`); return empty; }
  };
  const topic = insight?.topic ?? null;
  const theirs = recent.filter((m) => !m.mine);
  const query = clip([topic, ...theirs.slice(-3).map((m) => m.text)].filter(Boolean).join(". "), 500);
  const { keys, prs } = refsIn(recent.map((m) => m.text));
  const [rawFacts, refs] = await Promise.all([
    query ? safe("the knowledge net", () => sources.facts(query), []) : [],
    keys.length || prs.length ? safe("the mentioned issues", () => sources.refs({ keys, prs }), { jira: {}, prs: {} }) : { jira: {}, prs: {} },
  ]);
  const facts = rawFacts.map((f) => ({ f, trust: trustOf({ source: f.source, confirmedAt: f.confirmedAt, evaluation: f.evaluation, validUntil: f.validUntil }, f.check, now) }))
    .filter((x) => x.trust !== "stale")
    .slice(0, 4)
    .map(({ f, trust }) => ({ id: f.id, text: clip(f.content, 400), source: SOURCE[f.source] ?? f.source ?? null, at: f.createdAt ?? null, trust, said: TRUST_SAID[trust] }));
  const jira = keys.map((k) => refs.jira?.[k]).filter(Boolean);
  const pulls = prs.map((u) => refs.prs?.[u]).filter(Boolean);
  const code = await safe("the atlas", () => sources.code([topic, ...recent.map((m) => m.text)].filter(Boolean).join("\n"), jira.map((r) => r.key)), []);
  const personName = chat.isGroup ? theirs.at(-1)?.sender : chat.contactName ?? chat.title;
  const person = personName ? await safe("the person", () => sources.person(personName), null) : null;
  if (person) person.owns = jira.filter((r) => r.assignee && nameKey(r.assignee) === nameKey(person.name)).map((r) => r.key);
  return {
    topic: topic && { title: topic, about: `The topic of the last ${recent.length} messages` },
    facts,
    code: (code ?? []).slice(0, 5),
    mentioned: { jira, prs: pulls },
    person,
  };
}
