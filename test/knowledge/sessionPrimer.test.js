// Kepler's notes on a hosted session's first task (assistant/sessionPrimer.js): only trusted facts — of the session-mined
// facts recalled and then checked, 58 % were wrong or needed a correction —, only the ones close enough to
// the task, at most five within ~1,500 chars, never longer than the start's latency budget; each start recorded in
// knowledge_calls and its facts counted as recalled. In-memory database, Voyage stubbed.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import db, { packEmbedding, readPrimerFacts } from "../../core/db.js";
import { getConfig } from "../../core/config.js";
import { invalidateMemoryCache } from "../../assistant/memoryStore.js";
import { primeSession, recordPrimer, trusted, MIN_SIMILARITY, MAX_CHARS, NOTES_OPEN, PRIMER_TOOL } from "../../assistant/sessionPrimer.js";

// Every task points one way (e0); a fact at similarity s lies at angle acos(s) from it. A task saying "unrelated" points
// elsewhere (e2), orthogonal to every fact.
const DIM = 512;
const unit = (i) => Array.from({ length: DIM }, (_, j) => (j === i ? 1 : 0));
const at = (s) => Array.from({ length: DIM }, (_, j) => (j === 0 ? s : j === 1 ? Math.sqrt(1 - s * s) : 0));
const post = axios.post;
let voyage = async (_url, body) => ({ data: { data: body.input.map((t) => ({ embedding: /unrelated/.test(t) ? unit(2) : unit(0) })) } });
axios.post = (...a) => voyage(...a);
after(() => { axios.post = post; });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "primer-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const mem = getConfig().memory ?? (getConfig().memory = {});
const kept = { sessionStart: mem.sessionStart, sessionStartFacts: mem.sessionStartFacts };
after(() => Object.assign(mem, kept));

beforeEach(() => {
  db.exec("DELETE FROM fact_checks; DELETE FROM memories; DELETE FROM knowledge_calls");
  delete mem.sessionStart;
  delete mem.sessionStartFacts;
  invalidateMemoryCache();
});

// A fact as the net holds it. note: a synced note (its file written, its description shown); ctx: its source context.
function fact(content, { source = "chat", sim = 0.9, ctx = null, entities = [], note = null, archived = false, validUntil = null, review = "none", createdAt = "2026-11-01T10:00:00.000Z" } = {}) {
  let sourcePath = null;
  if (note) {
    sourcePath = path.join(tmp, `${note}.md`);
    fs.writeFileSync(sourcePath, content);
  }
  const id = Number(db.prepare(`INSERT INTO memories (content, embedding, created_at, source_context, source, entities, source_path, name, description, archived_at, valid_until, review_state)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(content, packEmbedding(at(sim)), createdAt, ctx, source, JSON.stringify(entities), sourcePath, note,
    note ? `${note}: what the note says` : null, archived ? "2026-11-10T00:00:00.000Z" : null, validUntil, review).lastInsertRowid);
  invalidateMemoryCache();
  return id;
}
// A fact with its check's last word.
function checked(content, opts, { verdict = null, answer = null } = {}) {
  const id = fact(content, opts);
  db.prepare(`INSERT INTO fact_checks (fact, origin, source, state, verdict, answer, createdAt) VALUES (?, 'used', 'x', 'done', ?, ?, ?)`).run(id, verdict, answer, new Date().toISOString());
  return id;
}
const shownIds = () => new Set(readPrimerFacts().filter(trusted).map((f) => f.id));

test("only trusted facts: Alex's notes, his chat, the checks' corrections, his profile, his on-call verdicts — any other source only once a check confirmed it", () => {
  const yes = [
    fact("A note of Alex's.", { source: "claude-code", note: "note-a" }),
    fact("Alex said so in chat.", { ctx: '{"kind":"tool","context":"Alex told me directly in chat"}' }),
    fact("A fact check's correction.", { source: "factcheck" }),
    fact("Alex's profile.", { source: "profile" }),
    fact("Watchdog 2026-11-13 (us latest): Gateway — msg Alex: a real problem.", { source: "oncall" }),
    // another source, confirmed: by the checker, by Alex, by the checker with Alex unable to judge
    checked("A session fact the checker confirmed.", { source: "session" }, { verdict: "confirmed" }),
    checked("A session fact Alex called true.", { source: "session" }, { verdict: "undecidable", answer: "true" }),
    checked("A mail fact confirmed, Alex could not judge.", { source: "mail" }, { verdict: "confirmed", answer: "unknown" }),
    // a note whose check was carried out on its file: the row is the note as it reads now
    checked("A note Alex added his words to.", { source: "claude-code", note: "note-b" }, { answer: "other" }),
    fact("Expires next year.", { validUntil: "2099-01-01T00:00:00.000Z" }),
  ];
  const no = [
    fact("Mined from a session.", { source: "session" }),
    fact("From a mail.", { source: "mail" }),
    fact("From a worker's merge.", { source: "delegation" }),
    fact("Kepler's reflection.", { source: "reflection" }),
    fact("A reflection stored as chat.", { ctx: '{"kind":"reflection","lookbackHours":48}' }),
    fact("Archived.", { archived: true }),
    fact("Expired.", { validUntil: "2026-01-01T00:00:00.000Z" }),
    fact("A note the evaluator doubts, not settled.", { source: "claude-code", note: "note-c", review: "pending" }),
  ];
  // refuted later: Alex's False over the checker's confirmation, a checker's refutation of a trusted fact, his backlog
  const refutedConfirmed = checked("Confirmed, then Alex said false.", { source: "session" }, { verdict: "confirmed", answer: "false" });
  const refutedChat = checked("Alex's chat the checker refuted.", {}, { verdict: "refuted" });
  const doubted = checked("Alex's chat he sent to the backlog.", {}, { answer: "backlog" });
  const undecided = checked("A session fact nobody could decide.", { source: "session" }, { verdict: "undecidable", answer: "unknown" });

  assert.deepEqual([...shownIds()].sort((a, b) => a - b), [...yes].sort((a, b) => a - b));
  for (const id of [...no, refutedConfirmed, refutedChat, doubted, undecided]) assert.ok(!shownIds().has(id), `#${id} left out`);
});

test("a task no trusted fact bears on closely enough gets no block at all", async () => {
  fact("Close, but not close enough.", { sim: MIN_SIMILARITY - 0.02 });
  fact("A session fact that would bear on it, unchecked.", { source: "session", sim: 0.95 });
  const p = await primeSession("Fix the login retry");
  assert.deepEqual(p, { block: null, facts: [], ms: p.ms, error: null });
  fact("Bears on everything but this.", { sim: 0.95 });
  assert.equal((await primeSession("Something unrelated")).block, null);
});

test("the closest facts first, at most five, each dated with its source; a ticket the task names or the session's repo ranks a little higher", async () => {
  const sims = [0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.6, 0.55];
  const ids = sims.map((s) => fact(`Fact at ${s}.`, { sim: s }));
  const ticket = fact("Fact at 0.88 about the ticket.", { sim: 0.88, entities: ["ticket:PROJ-12345"] });
  const repo = fact("Fact at 0.84 about the repo.", { sim: 0.84, entities: ["repo:billing-service"] });
  const p = await primeSession("Fix the login retry of PROJ-12345", { repo: "billing-service", now: new Date("2026-11-17T09:00:00Z") });
  const lines = p.block.split("\n");
  assert.equal(lines[0], NOTES_OPEN);
  assert.equal(lines[1], "Kepler's notes that may bear on this (as of 2026-11-17, verify before relying on them):");
  assert.equal(lines.at(-1), "</kepler_notes>");
  assert.deepEqual(lines.slice(2, -1), [
    "- Fact at 0.88 about the ticket. (chat, 2026-11-01)", // 0.88 + the boost passes 0.9
    "- Fact at 0.9. (chat, 2026-11-01)",
    "- Fact at 0.84 about the repo. (chat, 2026-11-01)", // 0.84 + the boost passes 0.85
    "- Fact at 0.85. (chat, 2026-11-01)",
    "- Fact at 0.8. (chat, 2026-11-01)",
  ]);
  assert.deepEqual(p.facts, [{ id: ticket, sim: 0.88 }, { id: ids[0], sim: 0.9 }, { id: repo, sim: 0.84 }, { id: ids[1], sim: 0.85 }, { id: ids[2], sim: 0.8 }]);

  mem.sessionStartFacts = 2;
  assert.equal((await primeSession("Fix the login retry")).facts.length, 2);
});

test("the block stays within ~1,500 chars: long facts are cut, and what does not fit stays out", async () => {
  for (let i = 0; i < 5; i++) fact(`${"long ".repeat(200)}${i}`, { sim: 0.9 - i / 100 });
  const p = await primeSession("Fix the login retry");
  assert.ok(p.block.length <= MAX_CHARS, `${p.block.length} chars`);
  assert.ok(p.facts.length >= 3 && p.facts.length < 5, `${p.facts.length} facts`);
  for (const line of p.block.split("\n").filter((l) => l.startsWith("- "))) assert.match(line, /… \(chat, 2026-11-01\)$/);
});

test("how a line reads: a confirmed fact says so, a note by its description and file dated by the file, a watchdog fact by its alert and Alex's verdict", async () => {
  checked("Mined and confirmed.", { source: "session", sim: 0.9 }, { verdict: "confirmed" });
  fact("The whole note, thousands of chars.", { source: "claude-code", note: "project_login", sim: 0.85 });
  fs.utimesSync(path.join(tmp, "project_login.md"), new Date("2026-11-10T12:00:00Z"), new Date("2026-11-10T12:00:00Z"));
  fact("Watchdog 2026-11-13 (us latest (1.25.0, a1b2c)): Gateway rejects requests — Since 03:20Z the gateway reports ... long round message. Alex: a real problem: the gateway's region, not our cause.", { source: "oncall", sim: 0.8 });
  fact("Watchdog 2026-10-20 (EU latest — Release 1.25.0, Transition Next→Latest): Backend deploy aborted — The deploy aborted at 07:36Z. Alex confirmed it: right, I am working on the release.", { source: "oncall", sim: 0.75 });
  const lines = (await primeSession("Fix the login retry")).block.split("\n").slice(2, -1);
  assert.deepEqual(lines, [
    "- Mined and confirmed. (session, confirmed, 2026-11-01)",
    "- project_login: what the note says (claude-code note project_login.md, 2026-11-10)",
    "- Watchdog 2026-11-13 (us latest (1.25.0, a1b2c)): Gateway rejects requests — Alex: a real problem: the gateway's region, not our cause. (oncall, 2026-11-01)",
    "- Watchdog 2026-10-20 (EU latest — Release 1.25.0, Transition Next→Latest): Backend deploy aborted — Alex confirmed it: right, I am working on the release. (oncall, 2026-11-01)",
  ]);
  // a note whose file is gone is not shown: the next sync archives it
  fs.rmSync(path.join(tmp, "project_login.md"));
  assert.equal((await primeSession("Fix the login retry")).facts.length, 3);
});

test("Voyage down or too slow: the session starts without notes, and the record says why", async (t) => {
  fact("Bears on it.", { sim: 0.9 });
  voyage = async () => { throw Object.assign(new Error("socket hang up"), { response: { status: 500 } }); };
  t.after(() => { voyage = async (_url, body) => ({ data: { data: body.input.map((x) => ({ embedding: /unrelated/.test(x) ? unit(2) : unit(0) })) } }); });
  const down = await primeSession("Fix the login retry, Voyage down");
  assert.equal(down.block, null);
  assert.match(down.error, /embedding API failed/);

  let release;
  voyage = () => new Promise((r) => { release = r; });
  const t0 = Date.now();
  const slow = await primeSession("Fix the login retry, Voyage slow", { budgetMs: 50 });
  assert.ok(Date.now() - t0 < 1000, "not held past its budget");
  assert.deepEqual([slow.block, slow.facts, slow.error], [null, [], "no notes within 50 ms"]);
  release({ data: { data: [{ embedding: unit(0) }] } });
});

test("switched off: no lookup at all", async () => {
  fact("Bears on it.", { sim: 0.9 });
  mem.sessionStart = false;
  let asked = 0;
  const was = voyage;
  voyage = async (...a) => { asked++; return was(...a); };
  try { assert.equal(await primeSession("Fix the login retry, off"), null); }
  finally { voyage = was; }
  assert.equal(asked, 0);
});

test("a start is recorded in knowledge_calls — its task first, the session, the facts with their similarity — and its facts count as recalled", () => {
  const a = fact("Shown.", { sim: 0.9 }), b = fact("Not shown.", { sim: 0.9 });
  const block = `${NOTES_OPEN}\n…\n</kepler_notes>`;
  recordPrimer({ sessionId: "s-1", cwd: tmp, task: "Fix the login retry", block, facts: [{ id: a, sim: 0.61 }], ms: 412, error: null });
  recordPrimer({ sessionId: "s-2", cwd: tmp, task: "Something unrelated", block: null, facts: [], ms: 380, error: null });
  const rows = db.prepare("SELECT tool, cwd, input, chars, empty, ms, error FROM knowledge_calls ORDER BY id").all();
  assert.deepEqual(rows, [
    { tool: PRIMER_TOOL, cwd: tmp, input: JSON.stringify({ task: "Fix the login retry", sessionId: "s-1", facts: [{ id: a, sim: 0.61 }] }), chars: block.length, empty: 0, ms: 412, error: null },
    { tool: PRIMER_TOOL, cwd: tmp, input: JSON.stringify({ task: "Something unrelated", sessionId: "s-2", facts: [] }), chars: 0, empty: 1, ms: 380, error: null },
  ]);
  const recalled = (id) => db.prepare("SELECT recall_count AS n, last_recalled_at AS at FROM memories WHERE id = ?").get(id);
  assert.equal(recalled(a).n, 1);
  assert.ok(recalled(a).at);
  assert.deepEqual(recalled(b), { n: 0, at: null });
});
