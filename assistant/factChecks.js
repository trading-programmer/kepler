// assistant/factChecks.js — the knowledge net checked against the world. A net that only ever adds and never learns
// what was wrong fills with noise: the facts need a selection, and only something outside the net can give it — a
// source, or the owner. Never an LLM reading the same facts: that is the net agreeing with itself.
//
// Which facts: those that are used (chat or a worker recalled them) and the evaluator's pending verdicts on the owner's
// notes. One read-only run per fact researches it as a session would and decides it: true, false, the right words, or
// as it is. Only an important fact no source decides goes to the owner — one card at a time in the Session Deck (True,
// False, or their own words), with what the research found and what is missing. Help me on a card: a run like the
// checker's looks into the one fact and recommends an answer with its source; the answer stays the owner's.
// A confirmed fact never sinks in recall; a false one is archived; the owner's words replace it.

import { getConfig } from "../core/config.js";
import { REPO_ROOT } from "../core/workspace.js";
import { assistantName, ownerFirstName, languageName } from "../core/identity.js";
import { phrase } from "../core/i18n.js";
import { formatLocalIsoDate } from "../core/localTime.js";
import {
  factCheckCandidates, insertFactCheck, reopenFactCheck, updateFactCheck, getFactCheck, readFactChecks, readTrainingChecks, readFactChecksHelping, lastFactQuestionAt, factQuestionCounts,
  knowledgeNetVersion, readMemory, setMemoryConfirmed, clearMemoryValidUntil, unarchiveMemory, archiveMemoriesBulk, setMemoryReview, getMeta, setMeta, getSessionRun, readLatestRunEvent, readLastRunWords,
} from "../core/db.js";
import { createCard, bindCard, openCards, setCardHandler, setCardHelper, setCardHelp, dropSession } from "./deck.js";
import { approvePending, appendToNote } from "./curation.js";
import { agentQuota, planFull, agentFor } from "./agents/quota.js";
import { agent } from "./agents/index.js";
import { isReserved } from "./claudeReserve.js";

export const FACT_SESSION = "fact-check";   // the deck entry the card sits on
const OPEN = new Set(["ask", "asked"]);       // a question waiting, or on the deck
export const OPTIONS = ["True", "False"];     // the owner's own words are the third answer
// With the local backlog on, a fourth: "Backlog" makes the finding an item to analyse (assistant/localBacklog.js kind
// "analysis", on later, no worker or repo: the owner assigns it), for what neither the owner nor a source can settle yet.
export const BACKLOG = "Backlog";
// On a fact that is not one of the owner's notes nobody may be able to settle it: the fact stays as it is (a confirmed
// fact never sinks, so a guess must not confirm it). Not on a note: an answer that does not hold puts it back to the
// owner (ANSWERED, core/db/factChecks.js).
export const DONT_KNOW = "Don't know";
const offersDontKnow = (row) => row.origin !== "review";
export const FINDINGS_EPIC = "FIND";
const optionsNow = async () => ((await import("./localBacklog.js")).backlogEnabled() ? [...OPTIONS, BACKLOG] : OPTIONS);
const MAX_ATTEMPTS = 2;                       // runs that brought no decision before a fact goes to the owner
const QUESTION_MAX = 140;
// Where a fact came from, in the prompts.
const SOURCE_LABELS = {
  session: () => "a Claude Code session",
  chat: () => `a chat with ${ownerFirstName()}`,
  reflection: () => `${assistantName()}'s reflection on a day`,
  "claude-code": () => `${ownerFirstName()}'s notes`,
  delegation: () => "a worker's merge",
  factcheck: () => "a fact check",
};
export const sourceLabel = (origin) => SOURCE_LABELS[origin]?.() ?? origin;
// Where a fact came from, for the card, the prompts and the stats: a reflection's facts are stored as the chat's (its
// prune cap and evaluation apply to them), but no chat with the owner said them.
export const originOf = (fact) => (fact.source === "chat" && /"kind"\s*:\s*"reflection"/.test(String(fact.sourceContext ?? "")) ? "reflection" : fact.source);
// Where a fact came from, for the prompts: a session's with the repo it was opened in, so the research looks there
// first — and knows that a session's work may have been in another repo.
export const whence = (fact) => {
  const repo = String(fact.sourceContext ?? "").match(/"repo"\s*:\s*"([^"]+)"/)?.[1];
  return `${sourceLabel(originOf(fact))}${repo ? ` opened in ${repo}` : ""}`;
};

// The card the owner reads, in their language; its buttons stay the deck's.
const CARD = {
  en: {
    "source.session": "a Claude Code session", "source.chat": "a chat with you", "source.reflection": "{assistant}'s reflection on a day",
    "source.claude-code": "your notes", "source.delegation": "a worker's merge", "source.factcheck": "a fact check",
    "status.outdated": "outdated", "status.needs-update": "in need of an update", "status.current": "current",
    from: "from {source}, {date}",
    evaluator: "the evaluator calls it {status}{why}",
    noSource: "{from} — no source decides it{evidence}",
    answersDo: "True confirms it, False archives it",
    unknownDoes: ", Don't know leaves it as it is",
    noteQuestion: "Does your note{name} still hold? True keeps it as it is; {falseDoes}.",
    falseDeletes: "False deletes it",
    falseRewrites: "False takes the evaluator's rewrite",
    falseAgrees: "False agrees with the evaluator and changes nothing",
  },
  de: {
    "source.session": "einer Claude-Code-Session", "source.chat": "einem Chat mit dir", "source.reflection": "der Reflexion von {assistant} über einen Tag",
    "source.claude-code": "deinen Notizen", "source.delegation": "dem Merge eines Workers", "source.factcheck": "einem Faktencheck",
    "status.outdated": "veraltet", "status.needs-update": "überarbeitungsbedürftig", "status.current": "aktuell",
    from: "aus {source}, {date}",
    evaluator: "laut Evaluator {status}{why}",
    noSource: "{from} — keine Quelle entscheidet es{evidence}",
    answersDo: "True bestätigt ihn, False archiviert ihn",
    unknownDoes: ", Don't know lässt ihn, wie er ist",
    noteQuestion: "Stimmt deine Notiz{name} noch? True behält sie, wie sie ist; {falseDoes}.",
    falseDeletes: "False löscht sie",
    falseRewrites: "False übernimmt die Umformulierung des Evaluators",
    falseAgrees: "False gibt dem Evaluator recht und ändert nichts",
  },
};
const cardWord = (kind, key) => (CARD.en[`${kind}.${key}`] ? phrase(CARD, `${kind}.${key}`) : key);

// The words an answer typed on a card, or a run's reply, may use — in every language the owner may write in.
const WORDS = {
  en: {
    unsure: ["don't know", "dont know", "do not know", "dunno", "no idea", "no clue", "not sure", "unsure"],
    no: ["false", "no", "not true"],
    yes: ["true", "yes", "correct"],
    nothing: ["nothing", "none", "n/a", "-"],
    net: ["knowledge net", "evaluator"],
    chatReply: ["understood", "sure", "okay", "ok", "got it", "certainly", "here is", "here's", "i've", "i have", "i am", "i'm", "i will", "i'll", "i can", "i need", "i don't", "i do not", "let me", "to answer"],
  },
  de: {
    unsure: ["weiß nicht", "weiss nicht", "weiß ich nicht", "weiss ich nicht", "keine ahnung", "nicht sicher"],
    no: ["falsch", "nein", "stimmt nicht"],
    yes: ["richtig", "ja", "stimmt", "korrekt"],
    nothing: ["nichts", "kein", "keine", "keins", "keines"],
    net: ["wissensnetz", "bewerter"],
    chatReply: ["verstanden", "gerne", "klar", "hier ist", "ich habe", "ich bin", "ich werde", "ich kann", "ich brauche"],
  },
};
// The words of every language as one regex alternation, the longest first ("not true" before "no").
const anyOf = (key) => Object.values(WORDS).flatMap((w) => w[key]).sort((a, b) => b.length - a.length)
  .map((w) => w.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")).join("|");

const conf = () => {
  const cfg = getConfig(), f = cfg.factChecks ?? {};
  return {
    enabled: f.enabled !== false, askEveryMs: (f.askEveryMinutes ?? 30) * 60_000,
    runBudgetUsd: f.runBudgetUsd ?? 3, model: f.model ?? cfg.runs?.reviewModel ?? null, helpBudgetUsd: f.helpBudgetUsd ?? 1,
  };
};
const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// ---- the queue ----------------------------------------------------------------------

// Every fact that wants a check gets its row, researched first — a pending note too. A note pending again after its
// check was done gets that row back, researched from the start.
export function enqueue() {
  let n = 0;
  for (const c of factCheckCandidates({ limit: 200 })) {
    const review = c.reviewState === "pending";
    const row = { origin: review ? "review" : "used", source: c.source, state: "queued" };
    if (c.checkId) reopenFactCheck(c.checkId, row);
    else insertFactCheck({ fact: c.id, ...row });
    n++;
  }
  return n;
}

// The tick's enqueue: reading the candidates is the costly part, so they are read when the net changed
// (knowledgeNetVersion: a fact stored, archived, evaluated), else every 15 min — a recall, an answer running out or a
// fact expiring moves no count. `now`: a test's own.
const ENQUEUE_EVERY_MS = 15 * 60_000;
let enqueued = { version: null, at: 0 };
export function enqueueWhenChanged(now = Date.now()) {
  const version = knowledgeNetVersion();
  if (version === enqueued.version && now - enqueued.at < ENQUEUE_EVERY_MS) return 0;
  enqueued = { version, at: now };
  return enqueue();
}

// ---- the worker ---------------------------------------------------------------------

// Where a run finds its sources, and how it may read them (the checker's and Help me's).
export const readingRules = (root, repos) => `Read only. The repos lie under ${root}${repos.length ? ` (${repos.join(", ")})` : ""}: ${ownerFirstName()}'s own checkouts. Read their mainline without touching
them: git -C <repo> fetch is fine, then git -C <repo> show origin/HEAD:<path>, git -C <repo> log origin/HEAD, git -C <repo>
grep <text> origin/HEAD. Never check out, switch, pull, stash or write a file: the fence refuses it. Your MCP servers may reach
tickets, builds, logs and the cloud, read-only. knowledge_search shows what else the net says, but the net is no source.
The assistant's own code (${assistantName()}), for a fact about it, lies at ${process.cwd().replace(/\\/g, "/")}: read it the same way (its git history, git show HEAD:<path>).
What is gone from the code now may have held when the fact was noted: git log -S <text> shows when it went, git show
<rev>:<path> how it was. A PR number, a commit or a file is one repo's: a session works across repos, so one the repo it was
opened in lacks, or has as something else, may be another's — look in the others (git -C <repo> log --all --oneline) before
calling the fact wrong. Something else under the same number refutes nothing.
Look things up yourself, as far as the fact needs; no sub-agents, nothing in the background: your run ends with your
final message, and nobody is there to wait for a task after it.`;

// The research of one fact: what a session would find out if the owner asked it, and its decision.
export function researchPrompt(fact, { root, repos }) {
  const owner = ownerFirstName(), me = assistantName(), lang = languageName();
  const note = fact.source === "claude-code";
  const doubt = fact.evaluationStatus && fact.evaluationStatus !== "current"
    ? `\n${me}'s evaluator thinks it is ${fact.evaluationStatus}${fact.staleReason ? `: ${fact.staleReason}` : ""}${fact.proposedContent ? `\nIts rewrite: ${fact.proposedContent}` : ""}`
    : "";
  return `You settle one fact from ${me}'s knowledge net — what ${me} noted about ${owner}'s work — as a senior engineer in a
Claude Code session would if ${owner} asked: look it up properly, decide, and say where it stands. ${owner} is not asked and
gets only what is important and nobody else can answer.

${readingRules(root, repos)}

The fact (${String(fact.createdAt).slice(0, 10)}, from ${whence(fact)})${note ? `, ${owner}'s own note${fact.name ? ` "${fact.name}"` : ""}` : ""}:
${fact.content}${doubt}

Judge its form first. The net keeps what holds and is worth knowing later. An opinion, a recommendation or a plan is a
fact only when ${owner} decided it, it is written down (a ticket, a doc, a commit) or a source shows it is being done — else
it is noise. A count that drifts is noise. What held when it was noted and no longer does — a status, a blocker, a
timeline, a plan since done, code since removed — is no error: it is history. Only a claim about how things are needs its
sources: look them up — the repos and their history, the tickets and docs, the builds, the logs, the cloud. Finding
nothing in one place is no answer before you have looked in the others.

Decide:
- "true": a source you read shows it holds now. Never from what sounds right, nor from the net (knowledge_search,
  knowledge_entity) or the evaluator: the net agreeing with itself decides nothing.
- "false": a source shows it was wrong when it was noted, or it is noise by its form.
- "text": something it says is wrong now — it is partly right, or it held and no longer does: the fact as it is right, one
  sentence in the fact's language, no drifting counts; what no longer holds in the past tense with its date ("Until
  2026-09-22, …"); and in "wrong" what in it does not hold. A fact that holds is "true", however much more you found
  about it: more detail, a newer commit or a fresh confirmation corrects nothing — "still holds" written into the net is
  noise.
- "ask": no source you can reach decides it, and it is important — acting on it wrongly would do real harm: how production
  is set up or configured, access and credentials, who is responsible for a live system, a release's state or date, an
  agreement or a commitment, how something works that ${owner} or the workers rely on. Say what you found and what exactly
  is missing: only ${owner} can tell it.
- "keep": no source decides it, and it is not important (who organised a meeting, a one-off past event, a detail nobody
  will act on): it stays as it is, unconfirmed, and nobody is asked.${note ? `

It is one of ${owner}'s notes: "true" keeps it as it is; "false" carries out the evaluator's view on it (deleted, or its
rewrite put in); "text" adds your words at its end, dated; "keep" leaves it as it is.` : ""}

Change nothing anywhere. End with exactly one fenced json block, nothing after it:
\`\`\`json
{"decision": "true" | "false" | "text" | "ask" | "keep", "text": "text only: the fact as it is right, else null", "wrong": "text only: what in the fact as noted does not hold, in ${lang}, one sentence, else null", "reason": "why, in ${lang}, two sentences at most", "source": "where it says so — the file and line at a commit, the ticket key, the build, the query; 150 characters at most, or null", "missing": "ask only: what only ${owner} can tell, in ${lang}, one sentence, else null"}
\`\`\``;
}

// A run's last fenced json block, parsed; null when there is none or it does not parse. A typographic opening quote
// closed with an ASCII one breaks the JSON: repaired before it gives up.
function lastJson(text) {
  const blocks = [...String(text ?? "").matchAll(/```json\s*([\s\S]*?)```/g)];
  if (!blocks.length) return null;
  const raw = blocks.at(-1)[1];
  for (const body of [raw, raw.replace(/„([^"„“\n]*)"/g, "„$1“").replace(/,\s*([\]}])/g, "$1")]) {
    try { return JSON.parse(body); } catch { /* the next repair */ }
  }
  return null;
}

const DECISIONS = ["true", "false", "text", "ask", "keep"];
// "Nothing", said where the wrong part goes: nothing is wrong.
const NOTHING = new RegExp(`^(${anyOf("nothing")})\\W*$`, "i");
// The run's decision; null when it gave none that can be carried out. A fact that holds is true, whatever more the run
// found; "text" is for what is wrong now, and the run names it — words that name nothing wrong are a confirmation, not
// an update appended to the owner's notes.
export function parseResearch(text) {
  const p = lastJson(text);
  if (!DECISIONS.includes(p?.decision)) return null;
  const words = p.decision === "text" ? String(p.text ?? "").trim() : "";
  if (p.decision === "text" && !words) return null;
  const wrong = p.decision === "text" ? whole(p.wrong) : null;
  if (p.decision === "text" && (!wrong || NOTHING.test(wrong))) {
    return { decision: "true", text: null, reason: whole(p.reason) ?? words, source: whole(p.source), missing: null, wrong: null };
  }
  return { decision: p.decision, text: words || null, reason: whole(p.reason), source: whole(p.source), missing: p.decision === "ask" ? whole(p.missing) : null, wrong };
}

// A true stands on a source: none, or one naming the net or the evaluator, is nobody's word — a run may decide from
// the net, its prompt notwithstanding.
const NET = new RegExp(`knowledge_(search|entity)|kepler-knowledge|${anyOf("net")}`, "i");
export const grounded = (d) => !!d.source && !NET.test(d.source);

// A corrected fact in the net, in place of the one it corrects (archived first: the store would
// take the correction for a duplicate of it). Its id; null when the store would not take it.
export async function storeCorrection(text, fact, why) {
  const { addMemory } = await import("./memoryStore.js");
  const r = await addMemory(text, { kind: "factcheck", context: why }, null, { source: "factcheck", entities: fact.entities });
  if (!r) return null;
  const id = Number(r.lastInsertRowid);
  setMemoryConfirmed(id);
  return id;
}

// counted: false for a run that says nothing about its fact (a restart cut it off, its setup failed). Two runs without
// a decision: the owner gets it, with why.
const requeue = (row, now, { counted = true } = {}) => updateFactCheck(row.id, !counted
  ? { state: "queued", runId: null }
  : row.attempts + 1 >= MAX_ATTEMPTS
    ? { state: "ask", attempts: row.attempts + 1, runId: null, checkedAt: now, help: JSON.stringify({ state: "failed", error: `${MAX_ATTEMPTS} research runs gave no decision.` }) }
    : { state: "queued", attempts: row.attempts + 1, runId: null });

// A decision carried out as the owner's answer would be (factAnswered). One of the owner's notes keeps its file the
// truth: true keeps it, false carries out the evaluator's view (Curation's approve), words go at its end, dated. Any
// other fact: true confirms it, false archives it, words replace it. Keep leaves it as it is — the evaluator's doubt
// dropped, or the note would be pending again on the next tick. The correction's id, when words replaced a fact.
async function carryOut(fact, d, { store }) {
  const why = `${assistantName()}'s fact check: ${d.reason ?? ""}${d.source ? ` (${d.source})` : ""}`;
  let stored = null;
  if (fact.source === "claude-code") {
    if (d.decision === "true") { setMemoryReview(fact.id, "rejected"); setMemoryConfirmed(fact.id); clearMemoryValidUntil(fact.id); }
    else if (d.decision === "false") approvePending(fact);
    else if (d.decision === "text") { appendToNote(fact.sourcePath, `**Update ${today()} (${assistantName()}, fact check):** ${d.text}`); setMemoryReview(fact.id, "approved"); }
    else if (fact.reviewState === "pending") setMemoryReview(fact.id, "rejected");
  } else if (d.decision === "true") {
    if (fact.reviewState === "pending") setMemoryReview(fact.id, "rejected");
    setMemoryConfirmed(fact.id);
  } else if (d.decision === "false") {
    archiveMemoriesBulk([fact.id], why);
  } else if (d.decision === "text") {
    archiveMemoriesBulk([fact.id], why);
    // Not stored (a duplicate of a fact already there, or no embedding): the fact stays as it was.
    try { stored = await store(d.text, fact, why); } catch (e) { console.warn(`[factChecks] correction of #${fact.id} not stored: ${e.message}`); }
    if (!stored) unarchiveMemory(fact.id);
  } else if (fact.reviewState === "pending") setMemoryReview(fact.id, "rejected");
  return stored;
}

// A run's decision on its fact. An important one no source decides goes to the owner, what the run found and what is
// missing on the card; everything else is settled here — and not held like the owner's answer (ANSWER_HOLDS): the
// evaluator judges a note again on its own schedule, earlier when its repo moved on.
export async function settleResearch(row, text, { store = storeCorrection } = {}) {
  const d = parseResearch(text), now = new Date().toISOString();
  if (!d) { requeue(row, now); return; }
  const fact = readMemory(row.fact);
  if (!fact || fact.archivedAt) { updateFactCheck(row.id, { state: "done", runId: null, checkedAt: now }); return; }
  if (d.decision === "ask") {
    const help = { state: "done", recommend: "unknown", verified: false, text: null, reason: [d.reason, d.missing].filter(Boolean).join(" ") || null, source: d.source };
    updateFactCheck(row.id, { state: "ask", runId: null, verdict: "undecidable", evidence: d.source, checkedAt: now, help: JSON.stringify(help) });
    return;
  }
  // A true on no source, or on the net: as it is.
  const decision = d.decision === "true" && !grounded(d) ? "keep" : d.decision;
  const correction = await carryOut(fact, { ...d, decision }, { store });
  const kept = decision === "keep" || (decision === "text" && !correction && fact.source !== "claude-code");
  updateFactCheck(row.id, {
    state: "done", runId: null, checkedAt: now, answeredAt: now, decidedBy: "kepler", evidence: d.source, correction,
    verdict: decision === "true" ? "confirmed" : kept ? "undecidable" : "refuted",
    answer: kept ? "unknown" : { true: "true", false: "false", text: "other" }[decision], reason: d.text ?? d.reason,
    contentHash: decision === "true" && fact.source === "claude-code" ? fact.contentHash : null,
  });
}

// A finished run's decision; a run that failed or vanished gives its fact another go. A run that failed after its
// answer (its budget ran out on the way out) still gave it.
export async function followRuns({ store = storeCorrection } = {}) {
  for (const row of readFactChecks("checking", { limit: 50 })) {
    const run = row.runId ? getSessionRun(row.runId) : null;
    if (run && !["done", "failed", "cancelled"].includes(run.status)) continue;
    const text = run?.status === "done" ? readLatestRunEvent(row.runId, "result")?.summary : run ? readLastRunWords(row.runId) : null;
    // A decision that cannot be carried out (a note gone from disk) ends that check, not the queue: unhandled, it would
    // throw on every tick and no other check would start again.
    if (run?.status === "done" || parseResearch(text)) {
      try { await settleResearch(row, text, { store }); } catch (e) {
        console.warn(`[factChecks] #${row.fact}: the decision was not carried out — ${e.message}`);
        updateFactCheck(row.id, { state: "done", checkedAt: new Date().toISOString(), reason: `Not carried out: ${e.message}` });
      }
      continue;
    }
    const { saysNothing } = await import("./runs.js");
    requeue(row, new Date().toISOString(), { counted: !saysNothing(run) });
  }
}

// The owner's local date, for the dated lines appended to a note.
const today = () => formatLocalIsoDate();

// One fact at a time, only when no other run is under way (a research or a watchdog round comes first) and while
// the quota of the agent the checks run on has room (Copilot's for one of its models, else background work's): the
// evaluator's doubts first, then the most recalled.
// What the queue waited for at the last tick that left it standing — the Knowledge station says it beside the count,
// so a waiting check is not read as waiting for the owner. null: it moved.
let waitsFor = null, heldSaid = null;
export async function startResearch(c = conf(), { quota = () => agentQuota(agentFor(c.model)), start = null } = {}) {
  if (readFactChecks("checking", { limit: 1 }).length) { waitsFor = "the check under way"; return; }
  if (planFull(quota())) { waitsFor = `room in ${agent(agentFor(c.model)).label}'s quota`; return; }
  const runs = await import("./runs.js");
  if (runs.runsUnderWay() > 0) { waitsFor = "another run to end"; return; }
  waitsFor = null;
  for (const row of readFactChecks("queued", { limit: 5 })) {
    const fact = readMemory(row.fact);
    if (!fact || fact.archivedAt) { updateFactCheck(row.id, { state: "done" }); continue; }
    const { ATLAS_REPOS } = await import("./atlas/index.js");
    const { runId } = await (start ?? runs.startRun)({
      title: `Fact check: #${fact.id}`, input: researchPrompt(fact, { root: REPO_ROOT, repos: ATLAS_REPOS }),
      repoPath: REPO_ROOT, workspace: "none", readOnly: "strict", maxBudgetUsd: c.runBudgetUsd, model: c.model,
      mine: false, // its decision is carried out here; mining its transcript would check facts about facts
      withoutNet: true,
    });
    updateFactCheck(row.id, { state: "checking", runId });
    return;
  }
}

// Where the questions stand (the orbit's line, the phone): the owner's, the ones being researched, the one on the deck,
// what was settled today; and the question laid aside.
export function questionsOverview(now = new Date()) {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const counts = factQuestionCounts(start.toISOString());
  return { ...counts, aside: factAside(now.getTime()), waitsFor: counts.queued ? waitsFor : null };
}

// The checks queued for the assistant's own research, in the order it takes them, with their fact — none waits for the
// owner.
export function queuedChecks(limit = 5) {
  return readFactChecks("queued", { limit }).map((row) => {
    const fact = readMemory(row.fact);
    return { id: row.id, fact: fact ? fact.name ?? fact.content.slice(0, 300) : null, origin: row.origin, source: row.source, since: row.createdAt };
  });
}

// ---- the owner ----------------------------------------------------------------------

// Yes, no, or the owner's own words: "False, because …" and "True, but …" keep their reason. That they cannot judge
// it, typed too: a note's card has no Don't-know button, and "No idea" must not read as False (a False deletes a note
// flagged outdated).
const UNSURE = new RegExp(`^(${anyOf("unsure")})(?![\\p{L}\\p{N}])[\\s:,.;–-]*`, "iu");
const NO = new RegExp(`^(${anyOf("no")})\\b[\\s:,.;–-]*`, "i");
const YES = new RegExp(`^(${anyOf("yes")})\\b[\\s:,.;–-]*`, "i");
export function readAnswer(text) {
  const t = String(text ?? "").trim();
  if (t.toLowerCase() === BACKLOG.toLowerCase()) return { answer: "backlog", reason: null };
  const unsure = UNSURE.exec(t);
  if (unsure) return { answer: "unknown", reason: t.slice(unsure[0].length).trim() || null };
  const no = NO.exec(t);
  if (no) return { answer: "false", reason: t.slice(no[0].length).trim() || null };
  const yes = YES.exec(t);
  if (yes) return { answer: "true", reason: t.slice(yes[0].length).trim() || null };
  return { answer: "other", reason: t };
}

async function fastLlm(caller, systemInstruction, question) {
  const [{ callBrainLlm }, { fastModel }] = await Promise.all([import("../brain/llm.js"), import("../core/llm.js")]);
  const { text } = await callBrainLlm({ caller, model: fastModel(), systemInstruction, question, disableThinking: true });
  return String(text ?? "").trim();
}

// One statement in the owner's language, answered with true or false; a short fact goes through the model too.
async function shorten(text) {
  const t = clip(text, 4000);
  return statementOf(await fastLlm("factchecks-question",
    `Rewrite the fact in ${languageName()} as one statement that can be answered with true or false, at most ${QUESTION_MAX} characters. Say exactly what it says — a plan stays a plan, a need a need; shorten only by leaving out detail. Keep names, numbers, identifiers and technical terms as they are. Reply with the statement only.`, `Fact: ${t}`), t);
}

// The model's statement, unless it answered like a chat ("Understood. I've absorbed the full context: …"): then the
// fact itself.
const CHAT_REPLY = new RegExp(`^(${anyOf("chatReply")})\\b`, "i");
export function statementOf(reply, fact) {
  const s = String(reply ?? "").trim().replace(/^["“]|["”]$/g, "");
  return whole(s && !CHAT_REPLY.test(s) ? s : fact) ?? "";
}

// A card's text stands whole, however long: a question and its context cut short leave no chance to answer it — what
// the model overshoots QUESTION_MAX by stays on the card.
const whole = (s) => String(s ?? "").replace(/\s+/g, " ").trim() || null;

// The fact as the owner put it right.
async function correct(fact, reason) {
  return fastLlm("factchecks-correction",
    `${ownerFirstName()} corrected a fact from their knowledge net. Rewrite the fact so it says what they say is right: in the fact's language (not the language of their words) and style, as short as the original or shorter, nothing they did not say, and no counts or status that will drift. Reply with the corrected fact only.`,
    `Fact: ${fact.content}\nOwner: ${reason}`);
}

// What False does to one of the owner's notes the evaluator doubted (curation.js approvePending).
const falseDoes = (fact) => phrase(CARD, fact.evaluationStatus === "outdated" ? "falseDeletes"
  : fact.evaluationStatus === "needs-update" && fact.proposedContent ? "falseRewrites" : "falseAgrees");

// The card: the question and one line of context (where the fact is from, what the research found), then what each
// answer does — without it a True on a fact the evaluator doubted is ambiguous. One of the owner's notes the evaluator
// doubted is asked by its name, with what the answer does to it: a statement made of its description would leave them
// guessing what True and False mean.
export async function cardOf(check, fact, { shortenText = shorten } = {}) {
  const status = fact.evaluationStatus ?? "outdated";
  const verdict = phrase(CARD, "evaluator", { status: cardWord("status", status), why: fact.staleReason ? `: ${fact.staleReason}` : "" });
  if (check.origin === "review" && fact.source === "claude-code") {
    return {
      question: phrase(CARD, "noteQuestion", { name: fact.name ? ` "${fact.name}"` : "", falseDoes: falseDoes(fact) }),
      result: `${fact.description ? `${whole(fact.description)} — ` : ""}${verdict}`,
    };
  }
  const statement = await shortenText(check.origin === "review" && fact.description ? fact.description : fact.content);
  const from = phrase(CARD, "from", { source: cardWord("source", originOf(fact)), date: String(fact.createdAt).slice(0, 10) });
  const context = check.origin === "review" ? `${from} — ${verdict}`
    : phrase(CARD, "noSource", { from, evidence: check.evidence ? `: ${check.evidence}` : "" });
  const does = `${phrase(CARD, "answersDo")}${offersDontKnow(check) ? phrase(CARD, "unknownDoes") : ""}`;
  return { question: statement, result: `${context} · ${does}` };
}

async function showCard(row, card) {
  const options = offersDontKnow(row) ? [...(await optionsNow()), DONT_KNOW] : await optionsNow();
  const id = createCard({ cwd: REPO_ROOT, result: card.result, question: card.question, options, owner: { kind: "fact", checkId: row.id, label: "Fact check" } });
  bindCard(id, FACT_SESSION);
  setCardHelp(id, helpView(row));
  return id;
}

const presentNow = async () => {
  const [{ isAtPc }, { inMeetingNow }] = await Promise.all([import("../core/atPc.js"), import("./calendarSync.js")]);
  return !getConfig().silentMode && !inMeetingNow() && await isAtPc();
};

// The open question's card (again after a restart: cards live in memory). Without a recommendation yet its Help me run
// goes first and the card follows once the run has ended — the questions are often too hard to answer without it; off
// the network the card comes at once, with the button.
async function showOpen(open, { online = sourcesOnline, start = startHelpRun } = {}) {
  if (helpOf(open)?.state === "running" || openCards().some((x) => x.id === open.cardId)) return;
  const fact = readMemory(open.fact);
  if (fact && online && !helpOf(open)) { if (!helpBusy()) await factHelp(open.id, { start }); return; } // else it waits for a run to end
  const card = fact ? await cardOf(open, fact, { shortenText: async () => open.question }) : { question: open.question, result: "" };
  updateFactCheck(open.id, { cardId: await showCard(open, card) });
}

// The open question on the deck, else the next one when its turn has come.
export async function askIfDue(c = conf(), { present = presentNow, shortenText = shorten, online = sourcesOnline, start = startHelpRun } = {}) {
  const [open] = readFactChecks("asked", { limit: 1 });
  if (open) { await showOpen(open, { online, start }); return; }
  if (factAside()) return;
  const last = lastFactQuestionAt();
  if (last && Date.now() - Date.parse(last) < c.askEveryMs) return;
  // Nothing waiting to be asked: no presence probe either (it may start a process).
  const waiting = readFactChecks("ask", { limit: 5 });
  if (!waiting.length || !(await present())) return;
  for (const row of waiting) {
    const fact = readMemory(row.fact);
    if (!fact || fact.archivedAt) { updateFactCheck(row.id, { state: "done" }); continue; }
    const card = await cardOf(row, fact, { shortenText: row.question ? async () => row.question : shortenText }); // shortened for the Training tab
    updateFactCheck(row.id, { state: "asked", question: card.question, askedAt: new Date().toISOString() });
    await showOpen(getFactCheck(row.id), { online, start });
    return;
  }
}

// ---- Later ---------------------------------------------------------------------------
// The owner lays the open question aside: it goes back among the waiting ones — the Training tab keeps it —, the deck
// asks none until the next day, and Show brings it back at once.
const ASIDE_KEY = "factChecks:aside";
export function factAside(now = Date.now()) {
  const a = JSON.parse(getMeta(ASIDE_KEY) ?? "null");
  return a && now < Date.parse(a.until) ? a : null;
}
export function factLater() {
  const [open] = readFactChecks("asked", { limit: 1 });
  if (!open) throw refused("no fact question is open");
  updateFactCheck(open.id, { state: "ask", cardId: null });
  dropSession(FACT_SESSION);
  const until = new Date();
  until.setHours(24, 0, 0, 0);
  setMeta(ASIDE_KEY, JSON.stringify({ id: open.id, question: open.question, until: until.toISOString() }));
  return factAside();
}
export async function factShowAside({ online = sourcesOnline, start = startHelpRun } = {}) {
  const a = JSON.parse(getMeta(ASIDE_KEY) ?? "null");
  setMeta(ASIDE_KEY, "null");
  const row = a && getFactCheck(a.id);
  // Settled meanwhile (the Training tab), or another question on the deck: nothing comes back.
  if (row?.state !== "ask" || readFactChecks("asked", { limit: 1 }).length) return;
  updateFactCheck(row.id, { state: "asked", askedAt: new Date().toISOString() });
  await showOpen(getFactCheck(row.id), { online, start });
}

// The owner's answer carried out. One of their synced notes (its file is the truth): true keeps it, false carries out
// the evaluator's verdict on the file (Curation's approve), their words go at its end, dated. Any other fact: true
// confirms it (back from the archive if it was archived, a correction stored for it goes; a doubt of the evaluator's is
// rejected), false archives it, their words replace it.
// A question still waiting (the Training tab answers those too) leaves the deck's card alone.
export async function factAnswered(id, text, { correctFact = correct, store = storeCorrection } = {}) {
  const check = getFactCheck(id);
  if (!check || !OPEN.has(check.state)) return;
  const { answer, reason } = readAnswer(text);
  updateFactCheck(id, { state: "done", answer, reason, answeredAt: new Date().toISOString(), assisted: helpOf(check)?.state === "done" ? 1 : 0 });
  if (check.state === "asked") dropSession(FACT_SESSION);
  const fact = readMemory(check.fact);
  // To the backlog: the fact stays as it is, unconfirmed, until the analysis settles it.
  if (answer === "backlog") { if (fact) updateFactCheck(id, { reason: await toBacklog(fact, check) }); return; }
  // The owner cannot judge it: the fact stays as it is.
  if (answer === "unknown") return;
  // Gone, or a note settled on the Curation page meanwhile: the answer is kept, nothing more to do.
  if (!fact || (check.origin === "review" && fact.reviewState !== "pending")) return;
  const why = `${ownerFirstName()} in a fact check${reason ? `: ${reason}` : ""}`;
  const dropCorrection = () => { if (check.correction) archiveMemoriesBulk([check.correction], why); };
  if (fact.source === "claude-code") {
    if (answer === "true") { setMemoryReview(fact.id, "rejected"); setMemoryConfirmed(fact.id); clearMemoryValidUntil(fact.id); updateFactCheck(id, { contentHash: fact.contentHash }); }
    else if (answer === "false") approvePending(fact);
    else { appendToNote(fact.sourcePath, `**Update ${today()} (${ownerFirstName()}, fact check):** ${reason}`); setMemoryReview(fact.id, "approved"); }
  } else if (answer === "true") {
    unarchiveMemory(fact.id);
    if (fact.reviewState === "pending") setMemoryReview(fact.id, "rejected");
    setMemoryConfirmed(fact.id);
    dropCorrection();
  } else if (answer === "false") {
    archiveMemoriesBulk([fact.id], why);
  } else {
    const corrected = await correctFact(fact, reason);
    const wasArchived = !!fact.archivedAt;
    archiveMemoriesBulk([fact.id], why);
    let stored = null;
    try { stored = await store(corrected, fact, why); } finally { if (!stored && !wasArchived) unarchiveMemory(fact.id); }
    if (stored) { dropCorrection(); updateFactCheck(id, { correction: stored }); }
  }
}

// The finding as an item to analyse on the local backlog, in the epic for findings (made the first time).
export async function toBacklog(fact, check) {
  const { addItem, addEpic, DEFAULT_BOARD } = await import("./localBacklog.js");
  const { getBacklogEpic } = await import("../core/db.js");
  if (!getBacklogEpic(DEFAULT_BOARD, FINDINGS_EPIC)) addEpic(DEFAULT_BOARD, { key: FINDINGS_EPIC, name: "Findings to analyse" });
  const from = `fact #${fact.id}, from ${sourceLabel(originOf(fact))}, ${String(fact.createdAt).slice(0, 10)}`;
  const item = addItem(DEFAULT_BOARD, {
    epic: FINDINGS_EPIC, title: clip(check.question || fact.content, 200), horizon: "later", kind: "analysis", src: [`Fact check ${check.id}`],
    desc: `A finding from ${assistantName()}'s knowledge net that nobody has confirmed — ${ownerFirstName()} does not know whether it holds (${from}${check.evidence ? `; the fact check found: ${check.evidence}` : ""}).

The fact:
${fact.content}

Find out first whether it holds, since when, what it affects and why; propose a fix if one is due.`,
  });
  return item.id;
}

setCardHandler("fact", (owner, answer) => {
  factAnswered(owner.checkId, answer).catch((e) => console.warn(`[factChecks] answer to check ${owner.checkId} not carried out: ${e.message}`));
});

// ---- Help me -------------------------------------------------------------------------
// Advice before the owner answers. Not a model reading the net: a run like the checker's, for the one fact, against
// the sources — it recommends True, False, Backlog or the right words, and names where it found them. The card shows
// it (a text only fills the owner's field); the owner answers. An answer given after a recommendation is marked
// assisted and left out of factCheckStats' sources.

const HELP_POLL_MS = 5_000;
const HELP_RUNS_MAX = 3;                      // at once: the Training tab can ask for many
const helpBusy = () => readFactChecksHelping().length >= HELP_RUNS_MAX;
const RECOMMENDS = ["true", "false", "backlog", "text", "unknown"];
const refused = (message) => Object.assign(new Error(message), { status: 409 });
const helpOf = (row) => (row.help ? JSON.parse(row.help) : null);
// What the card shows: the button until it is pressed, then what the run found.
const helpView = (row, help = helpOf(row)) => (!help ? { state: "idle" } : help.state === "running" ? { state: "running" } : help);

// Before its card is on the deck the row keeps it: the card comes with it.
function showHelp(row, help) {
  updateFactCheck(row.id, { help: JSON.stringify(help) });
  if (openCards().some((x) => x.id === row.cardId)) setCardHelp(row.cardId, helpView(row, help));
}

export function helpPrompt(fact, { question, context, options }, { root, repos }) {
  const owner = ownerFirstName(), me = assistantName(), lang = languageName();
  const backlog = options.includes(BACKLOG), unknown = options.includes(DONT_KNOW);
  const recommends = RECOMMENDS.filter((r) => (backlog || r !== "backlog") && (unknown || r !== "unknown")).map((r) => `"${r}"`).join(" | ");
  return `${owner} is asked about a fact from ${me}'s knowledge net — what ${me} noted about ${owner}'s work — and wants your
advice before answering. Find out whether it holds, against its sources, and recommend the answer. The answer stays
${owner}'s: tell what you found, not what sounds right.

${readingRules(root, repos)}

The card:
${question}
${context}

The fact (${String(fact.createdAt).slice(0, 10)}, from ${whence(fact)}):
${fact.content}${fact.proposedContent ? `\n\nThe evaluator's rewrite of it:\n${fact.proposedContent}` : ""}

What ${owner} can answer:
- true: it holds.
- false: it was never right, or it is not worth keeping.${backlog ? "\n- backlog: nobody can settle it now; it becomes an item on the backlog, to analyse later." : ""}
- text: it is partly right, or it held when it was noted and no longer does — ${owner}'s words replace it. Give the fact as
  it is right, one sentence in ${lang}; what no longer holds as history, in the past tense with its date ("Until 2026-08-18 …").${unknown ? `
- unknown ("${DONT_KNOW}"): no source you can reach decides it, nor does its form — the fact stays as it is, neither
  confirmed nor archived.` : ""}

Judge its form first. The net should keep what holds and is worth knowing later. An opinion, a recommendation or a plan
is a fact only when ${owner} decided it, it is written down (a ticket, a doc, a commit) or a source shows it is being done —
else it is noise: recommend false at once, after one quick look for such a decision at most. Only a claim about how
things are needs its sources. Finding nothing about it refutes nothing. When no source you can reach decides it, say
that plainly and recommend ${unknown ? "unknown — never true for what you could not check: a confirmed fact never sinks in recall" : "what you can defend"}. "verified" is true only when a source you read, or the fact's form,
decides it; false when you lean on what you could not check — ${owner} then sees a lean, not a recommendation.

Change nothing anywhere. End with exactly one fenced json block, nothing after it:
\`\`\`json
{"recommend": ${recommends}, "verified": true | false, "text": "text only: the fact as it is right, else null", "reason": "why, in ${lang}, two sentences at most", "source": "where it says so — the file and line at a commit, the ticket key, the build, the query; 150 characters at most, or null"}
\`\`\``;
}

// The run's recommendation; null when it gave none that can be shown.
export function parseHelp(text) {
  const p = lastJson(text);
  if (!RECOMMENDS.includes(p?.recommend)) return null;
  const words = p.recommend === "text" ? String(p.text ?? "").trim() : "";
  if (p.recommend === "text" && !words) return null;
  return { recommend: p.recommend, verified: p.verified === true, text: words || null, reason: whole(p.reason), source: whole(p.source) };
}

const startHelpRun = async (opts) => (await import("./runs.js")).startRun(opts);

// Help me on an open question: the deck's, before its card or on it, or one on the Training tab. Off the network its
// sources sit behind, the card says so; pressed again while it runs, nothing changes.
export async function factHelp(id, { start = startHelpRun } = {}) {
  const check = getFactCheck(id);
  if (!check || !OPEN.has(check.state)) throw refused("this fact check is not open");
  if (helpOf(check)?.state === "running") return;
  const fact = readMemory(check.fact);
  if (!fact) throw refused("the fact is gone");
  if (!sourcesOnline) { showHelp(check, { state: "failed", error: "No source reachable — the network is down." }); return; }
  if (helpBusy()) throw refused(`${HELP_RUNS_MAX} Help me runs are reading already — another once one has ended`);
  const c = conf();
  const [{ ATLAS_REPOS }, base] = await Promise.all([import("./atlas/index.js"), optionsNow()]);
  const options = offersDontKnow(check) ? [...base, DONT_KNOW] : base;
  const card = await cardOf(check, fact, { shortenText: async (t) => check.question ?? whole(t) ?? "" });
  const { runId } = await start({
    title: `Fact check help: #${fact.id}`, input: helpPrompt(fact, { question: card.question, context: card.result, options }, { root: REPO_ROOT, repos: ATLAS_REPOS }),
    repoPath: REPO_ROOT, workspace: "none", readOnly: "strict", maxBudgetUsd: c.helpBudgetUsd, model: c.model,
    mine: false, limited: false, // the owner waits for it; the other runs' slots are not its to wait for
    interactive: true, // the owner's button: never held for Claude's reserve
    withoutNet: true,
  });
  showHelp(check, { state: "running", runId, at: new Date().toISOString() });
  followSoon();
}

// The open questions' Help me runs, once one ended: its recommendation, or why there is none (the button is back).
// True while one still runs.
export function followHelp() {
  let running = false;
  for (const row of readFactChecksHelping()) {
    const { runId } = helpOf(row);
    const run = getSessionRun(runId);
    if (run && !["done", "failed", "cancelled"].includes(run.status)) { running = true; continue; }
    const found = run?.status === "done" ? parseHelp(readLatestRunEvent(runId, "result")?.summary) : null;
    showHelp(row, found ? { state: "done", ...found } : { state: "failed", error: helpFailure(run, conf()) });
  }
  return running;
}

// Why a Help me run left no recommendation, and what it had found by then — a run may have read the right source
// before it ran out.
export function helpFailure(run, c, lastWords = run ? readLastRunWords(run.id) : null) {
  const why = !run ? "The run is gone."
    : /orphaned by server restart/.test(run.error ?? "") ? `A restart of ${assistantName()} cut the run off — press Help me again.`
    : /max_budget/.test(`${run.error ?? ""} ${readLatestRunEvent(run.id, "result")?.summary ?? ""}`) ? `The run used up its budget ($${c.helpBudgetUsd}) before it answered.`
    : run.status === "done" ? "The run ended without a recommendation."
    : "The run was cut off.";
  const said = String(lastWords ?? "").replace(/```[\s\S]*?```/g, "").replace(/\s+/g, " ").trim();
  return said ? `${why} What it had found: ${clip(said, 320)}` : why;
}

let helpTimer = null;
function followSoon() {
  if (helpTimer) return;
  helpTimer = setInterval(() => {
    let running = false;
    try { running = followHelp(); } catch (e) { console.warn(`[factChecks] help not followed: ${e.message}`); }
    if (running) return;
    clearInterval(helpTimer); helpTimer = null;
    const [open] = readFactChecks("asked", { limit: 1 });
    if (open) showOpen(open).catch((e) => console.warn(`[factChecks] card after its help not shown: ${e.message}`));
  }, HELP_POLL_MS);
  helpTimer.unref?.();
}

setCardHelper("fact", (owner) => factHelp(owner.checkId));

// ---- Training ------------------------------------------------------------------------
// The phone's Training tab: the open questions to swipe, those with a recommendation first, the deck's asked one too —
// True, False, Backlog, the owner's words and Help me as on the deck's card (assistant/mobile.js: answer and help name
// the check). The phone keeps them for a dead zone.

export const TRAINING_SHOWN = 40;

// The cards as the deck shows them; a question the tick has not shortened yet stands as its fact, whole.
export async function trainingCards({ limit = TRAINING_SHOWN } = {}) {
  const options = await optionsNow();
  const cards = [];
  for (const row of readTrainingChecks(limit)) {
    const fact = readMemory(row.fact);
    if (!fact || fact.archivedAt) continue; // its turn on the deck settles it (askIfDue)
    const card = await cardOf(row, fact, { shortenText: async (t) => row.question ?? whole(t) ?? "" });
    cards.push({ checkId: row.id, question: card.question, result: card.result, options: offersDontKnow(row) ? [...options, DONT_KNOW] : options, help: helpView(row) });
  }
  return cards;
}

// The Training tab's questions shortened as the deck's card would have them: a model call each, once (the row keeps it).
export async function prepareTraining({ shortenText = shorten, limit = TRAINING_SHOWN } = {}) {
  for (const row of readTrainingChecks(limit)) {
    const fact = row.question ? null : readMemory(row.fact);
    if (fact) updateFactCheck(row.id, { question: (await cardOf(row, fact, { shortenText })).question });
  }
}

// ---- the tick ------------------------------------------------------------------------

// online: whether the sources are reachable — background.js workNetworkNow(), always true where no
// workNetwork.check is configured. Only the research and Help me need it: a run off the work network would find no
// source; the owner's open question comes back on the deck after a restart either way.
let ticking = false, sourcesOnline = true;
export async function factCheckTick({ online = true } = {}) {
  const c = conf();
  if (!c.enabled || ticking) return;
  ticking = true;
  sourcesOnline = online;
  try {
    enqueueWhenChanged();
    await followRuns();
    if (!online) waitsFor = "the work network";
    else try { await startResearch(c); heldSaid = null; } catch (e) {
      // Claude held for the background is a wait, said once while it lasts (2026-12-02: the same WARN line every
      // minute all morning); anything else is said each time.
      if (!isReserved(e)) console.warn(`[factChecks] research deferred: ${e.message}`);
      else { waitsFor = `${e.reserve?.kind === "requests" ? "Copilot" : "Claude"} (background work is held)`; if (heldSaid !== e.message) { heldSaid = e.message; console.log(`[factChecks] research waits: ${e.message}`); } }
    }
    followHelp(); // after a restart: what its run left, before the card comes back with it
    await askIfDue(c);
    try { await prepareTraining(); } catch (e) { console.warn(`[factChecks] training not prepared: ${e.message}`); }
  } finally {
    ticking = false;
  }
}
